import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fingerprint, readTabsAtOnce, replaceTabRows } from "@/lib/dashboard/fast-copy";
import { isPrivateSheet, PASSBOOK_SHEET_ID, privateTabs } from "@/lib/dashboard/sheets";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { selectAll } from "@/lib/supabase/select-all";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseBankTab, parseInLieuTab, parseSaleRows, parseSalesTab } from "./parse";
import { unreadLayout } from "./sync-check";
import { dueTabs, wantedTabs } from "./plan";
import type { Line, Pay } from "./summary";

// Copies the tabs of the 2026 Sales Passbook Monitoring sheet into Gold Aces (sheet to Gold Aces only; nothing is ever written to the sheet). Tabs are copied a few at a time, the first copy
// of the whole year fills in by itself over a few runs; after that only the current month is copied, once a day. The Super Admin's refresh button copies every tab.
// The tabs of a run are read in one call, a tab whose cells have not changed since the last copy is not written again, and each tab's rows are replaced in one step
// (a failure leaves the last good copy as it was). Rows typed another way are kept, with their cells as typed and what to check (`problems`).

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

/** Scheduled runs ask Apps Script nothing while everything is copied and the current month was copied less than a day ago (a restart asks once more). */
let quietUntil = 0;
/** Whether the in-lieu copy table is there (migration 93), asked once per server start: before it, the IN LIEU OF DOCS tab is not read. */
let inLieuTable: boolean | null = null;
/** Whether the whole-row copy of the sales tabs is there (migration 94), asked once per server start. */
let saleRowsTable: boolean | null = null;


export async function syncPaymentSheets(opts: { maxTabs?: number; force?: boolean; today?: string; now?: number; since?: number; skip?: string[] } = {}): Promise<{ copied: { tab: string; rows: number; problems: number }[]; unchanged: number; failed: { tab: string; error: string }[]; skipped?: string; remaining: number; carStates: { plate: string; from: string | null; to: string }[] }> {
  if (!isPrivateSheet(PASSBOOK_SHEET_ID)) return { copied: [], unchanged: 0, failed: [], skipped: "the Google Apps Script bridge is not set up for this sheet", remaining: 0, carStates: [] };
  if (!opts.force && opts.since === undefined && Date.now() < quietUntil) return { copied: [], unchanged: 0, failed: [], remaining: 0, carStates: [] };
  const client = db(), now = opts.now ?? Date.now(), today = opts.today ?? new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
  const [{ data: stateRows }, tabs] = await Promise.all([client.from("sheet_sync_tabs").select("tab, synced_at, cells_hash, error"), privateTabs(PASSBOOK_SHEET_ID)]);
  const state = new Map((stateRows ?? []).map((r) => [String(r.tab), { synced_at: (r.synced_at as string | null) ?? null, cells_hash: (r.cells_hash as string | null) ?? null, error: (r.error as string | null) ?? null }]));
  if (saleRowsTable === null) saleRowsTable = !(await client.from("sheet_sale_rows").select("row_no").limit(1)).error; // migration 94
  if (inLieuTable === null) inLieuTable = !(await client.from("sheet_in_lieu").select("row_no").limit(1)).error; // migration 93
  const all = dueTabs(wantedTabs(tabs.map((t) => t.name)).filter((w) => w.kind !== "inlieu" || inLieuTable), state, today, now, opts.force, opts.since ?? null, opts.skip);
  const due = all.slice(0, opts.maxTabs ?? 4);
  if (!opts.force && opts.since === undefined && all.length === 0) quietUntil = Date.now() + 60 * 60_000; // nothing due: look again in an hour (the current month turns due once a day)
  const copied: { tab: string; rows: number; problems: number }[] = [], failed: { tab: string; error: string }[] = [], carStates: { plate: string; from: string | null; to: string }[] = [];
  let unchanged = 0;
  const salesTabs: string[] = [];
  const read = await readTabsAtOnce(PASSBOOK_SHEET_ID, due.map((w) => w.tab), { colors: "row" }); // the sales tabs' row fills mean something
  const stamp = new Date(now).toISOString();
  await Promise.all(due.map(async (w) => {
    const got = read.get(w.tab), before = state.get(w.tab);
    try {
      if (!got?.rows) throw new Error(got?.error ?? "could not be read");
      const hash = fingerprint(w.kind === "sales" && got.colors ? [...got.rows, got.colors] : got.rows);
      if (before?.cells_hash === hash && !before.error) { // nothing changed in the sheet since the last copy
        unchanged++;
        await client.from("sheet_sync_tabs").update({ synced_at: stamp }).eq("tab", w.tab);
        if (w.kind === "sales" && opts.since !== undefined) salesTabs.push(w.tab); // a manual refresh also rebuilds the sale records of an unchanged tab (Transactions reads them)
        return;
      }
      let rows: Record<string, unknown>[];
      if (w.kind === "bank") {
        rows = parseBankTab(got.rows, w.tab).map((l) => ({ tab: l.tab, row_no: l.row, account: l.account, line_date: l.date, tc: l.tc, ref: l.ref, particulars: l.particulars, plate_no: l.plate, debit: l.debit, credit: l.credit, balance: l.balance, remarks: l.remarks, txn_type: l.type, mode: l.mode, note: l.note, raw: l.raw, problems: l.problems, synced_at: stamp }));
        await replaceTabRows(client, "sheet_bank_lines", w.tab, rows);
      } else if (w.kind === "inlieu") {
        rows = parseInLieuTab(got.rows, w.tab).map((l) => ({ tab: l.tab, row_no: l.row, status: l.status, released_on: l.releasedOn, buyer: l.buyer, plate_no: l.plate, amount: l.amount, paid: l.paid, notes: l.notes, raw: l.raw, problems: l.problems, synced_at: stamp }));
        await replaceTabRows(client, "sheet_in_lieu", w.tab, rows);
      } else {
        rows = parseSalesTab(got.rows, w.tab).map((p) => ({ tab: p.tab, row_no: p.row, stage: p.stage, buyer: p.buyer, plate_no: p.plate, sale_type: p.saleType, agreed_price: p.agreedPrice, bank: p.bank, pay_date: p.date, amount: p.amount, ar_no: p.arNo, raw: p.raw, problems: p.problems, synced_at: stamp }));
        const sales = parseSaleRows(got.rows, w.tab, got.colors ?? []);
        const unread = unreadLayout(got.rows, sales.length);
        if (unread) throw new Error(unread); // before anything is replaced
        await replaceTabRows(client, "sheet_sale_payments", w.tab, rows);
        if (saleRowsTable) await replaceTabRows(client, "sheet_sale_rows", w.tab, sales.map((r) => ({ tab: r.tab, row_no: r.row, plate_no: r.plate, buyer: r.buyer, sale_type: r.saleType, split_status: r.splitStatus, approval: r.approval, agreed_price: r.agreedPrice,
          trade_in_value: r.tradeIn?.value ?? null, trade_in_car: r.tradeIn?.car ?? "", trade_in_date: r.tradeIn?.date ?? null, sheet_balance: r.sheetBalance, remarks: r.remarks, fill: r.fill, state: r.state, raw: r.raw, problems: r.problems, synced_at: stamp })));
      }
      await client.from("sheet_sync_tabs").upsert({ tab: w.tab, kind: w.kind, rows_copied: rows.length, synced_at: stamp, error: null, cells_hash: hash }, { onConflict: "tab" });
      copied.push({ tab: w.tab, rows: rows.length, problems: rows.filter((r) => (r.problems as string[]).length > 0).length });
      if (w.kind === "sales") salesTabs.push(w.tab);
    } catch (e) {
      const error = (e instanceof Error ? e.message : "unknown").slice(0, 300);
      failed.push({ tab: w.tab, error });
      await client.from("sheet_sync_tabs").upsert({ tab: w.tab, kind: w.kind, error, synced_at: before?.synced_at ?? null, cells_hash: before?.cells_hash ?? null }, { onConflict: "tab" });
    }
  }));
  // the sale records, their payments and the cars' status follow the sheet: one tab after the other, as a car can be in two months
  for (const tab of due.map((w) => w.tab).filter((t) => salesTabs.includes(t))) {
    try { carStates.push(...(await (await import("./sales-import")).importSheetSales(tab)).carStates); }
    catch (e) { failed.push({ tab, error: `copied, but the sale records could not be updated: ${(e instanceof Error ? e.message : "unknown").slice(0, 200)}` }); }
  }
  if (copied.length) { try { revalidateTag(PAYMENTS_TAG, "max"); } catch { /* outside a request (a script): nothing is kept */ } }
  return { copied, unchanged, failed, remaining: Math.max(0, all.length - due.length), carStates };
}

/** The Payments dashboard's copy in this server's memory: read from the database once, then again only after a copy brought something new. */
export const PAYMENTS_TAG = "payments-copy";

/** Everything the Payments tab needs, read from Gold Aces' own copy (fast), and kept in memory between copies (every month click used to read it all again). */
export async function loadPaymentsData(): Promise<{ lines: Line[]; pays: (Pay & { bank: string })[]; synced: { tabs: number; latest: string | null; failing: number } }> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 900, expire: 86_400 });
  cacheTag(PAYMENTS_TAG);
  const client = db();
  const [lines, pays, { data: state }] = await Promise.all([
    selectAll<{ tab: string; row_no: number; account: string; line_date: string; debit: number | string | null; credit: number | string | null; balance: number | string | null; txn_type: string; mode: string; plate_no: string }>((from, to) => client.from("sheet_bank_lines").select("tab, row_no, account, line_date, debit, credit, balance, txn_type, mode, plate_no").not("line_date", "is", null).order("line_date").order("tab").order("row_no").range(from, to) as unknown as PromiseLike<{ data: never[] | null; error: { message: string } | null }>),
    selectAll<{ tab: string; row_no: number; stage: string; buyer: string; plate_no: string; bank: string; pay_date: string | null; amount: number | string; ar_no: string }>((from, to) => client.from("sheet_sale_payments").select("tab, row_no, stage, buyer, plate_no, bank, pay_date, amount, ar_no").order("tab").order("row_no").range(from, to) as unknown as PromiseLike<{ data: never[] | null; error: { message: string } | null }>),
    client.from("sheet_sync_tabs").select("tab, synced_at, error"),
  ]);
  const n = (v: number | string | null) => (v === null ? null : Number(v));
  const synced = (state ?? []).map((s) => s.synced_at as string | null).filter((x): x is string => !!x).sort();
  return {
    lines: lines.map((l) => ({ account: l.account, date: l.line_date, debit: n(l.debit), credit: n(l.credit), balance: n(l.balance), type: l.txn_type, mode: l.mode as Line["mode"], plate: l.plate_no, row: l.row_no, tab: l.tab })),
    pays: pays.map((p) => ({ stage: p.stage as Pay["stage"], bank: p.bank, amount: Number(p.amount), arNo: p.ar_no, date: p.pay_date, buyer: p.buyer, plate: p.plate_no, tab: p.tab, row: p.row_no })),
    synced: { tabs: (state ?? []).length, latest: synced[synced.length - 1] ?? null, failing: (state ?? []).filter((s) => !!s.error).length },
  };
}
