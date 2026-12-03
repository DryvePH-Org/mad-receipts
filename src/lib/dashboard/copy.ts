import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseHolds, parsePurchases } from "./buy";
import { copyTabs, dueCopyTabs, entryRow, holdRow, purchaseRow, soldRow, TABLE, type CopiedSheet, type CopyTab } from "./copy-plan";
import { fingerprint, readTabsAtOnce, replaceTabRows } from "./fast-copy";
import { parseEntries, parseSold } from "./sell";
import { BUY_SHEET_ID, loadTabInfo, SELL_SHEET_ID } from "./sheets";

// Copies the Buy and Sell sheets into Gold Aces' own tables, one clean row for each row of the sheet (sheet to Gold Aces only; nothing is ever written to the sheet).
// Copied when the button on the dashboard is pressed, a few tabs per step: the tabs of a step are read in one call, a tab whose cells have not changed since the last
// copy is not written again, and each tab's rows are replaced in one step, so a failure leaves the last good copy as it was.

export type { CopiedSheet };
const SHEET_ID: Record<CopiedSheet, () => string> = { buy: () => BUY_SHEET_ID, sell: () => SELL_SHEET_ID };

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

/** The clean rows of one tab, ready for its table. */
function rowsOf(t: CopyTab, cells: string[][]): Record<string, unknown>[] {
  switch (t.kind) {
    case "purchases": return parsePurchases(cells, t.tab).map(purchaseRow);
    case "hold": return parseHolds(cells).map(holdRow);
    case "sold": return parseSold(cells, t.tab).map(soldRow);
    case "entries": return parseEntries(cells, t.tab).map((e) => entryRow(t.tab, e));
  }
}

export interface CopyResult { copied: { tab: string; rows: number; problems: number }[]; unchanged: number; failed: { tab: string; error: string }[]; remaining: number }

/** `only`: copy just the tabs it accepts (the 5-minute run copies this month's and last month's Sold tabs). */
export async function copySheet(sheet: CopiedSheet, opts: { since: number; skip?: string[]; maxTabs?: number; only?: (tab: string) => boolean }): Promise<CopyResult> {
  const client = db(), sheetId = SHEET_ID[sheet]();
  const [{ data: stateRows, error }, tabInfo] = await Promise.all([client.from("sheet_copy_tabs").select("tab, synced_at, cells_hash, error").eq("sheet", sheet), loadTabInfo(sheetId)]);
  if (error) throw new Error(error.message);
  const state = new Map((stateRows ?? []).map((r) => [String(r.tab), r as { synced_at: string | null; cells_hash: string | null; error: string | null }]));
  const all = dueCopyTabs(copyTabs(sheet, tabInfo.map((t) => t.name)).filter((t) => !opts.only || opts.only(t.tab)), new Map([...state].map(([k, v]) => [k, v.synced_at])), opts.since, opts.skip);
  const due = all.slice(0, opts.maxTabs ?? 6);
  const read = await readTabsAtOnce(sheetId, due.map((t) => t.tab));
  const out: CopyResult = { copied: [], unchanged: 0, failed: [], remaining: Math.max(0, all.length - due.length) };
  const stamp = new Date().toISOString();
  await Promise.all(due.map(async (t) => {
    const got = read.get(t.tab), before = state.get(t.tab);
    try {
      if (!got?.rows) throw new Error(got?.error ?? "could not be read");
      const hash = fingerprint(got.rows);
      if (before?.cells_hash === hash && !before.error) { // nothing changed in the sheet since the last copy
        out.unchanged++;
        await client.from("sheet_copy_tabs").update({ synced_at: stamp }).eq("sheet", sheet).eq("tab", t.tab);
        return;
      }
      const rows: Record<string, unknown>[] = rowsOf(t, got.rows).map((r) => ({ ...r, synced_at: stamp }));
      const n = await replaceTabRows(client, TABLE[t.kind], t.tab, rows);
      await client.from("sheet_copy_tabs").upsert({ sheet, tab: t.tab, kind: t.kind, rows_copied: n, synced_at: stamp, error: null, cells_hash: hash }, { onConflict: "sheet,tab" });
      out.copied.push({ tab: t.tab, rows: n, problems: rows.filter((r) => (r.problems as string[]).length > 0).length });
    } catch (e) {
      const message = (e instanceof Error ? e.message : "unknown").slice(0, 300);
      out.failed.push({ tab: t.tab, error: message });
      // the rows of the last good copy stay as they were; only the problem is noted
      await client.from("sheet_copy_tabs").upsert({ sheet, tab: t.tab, kind: t.kind, error: message, synced_at: before?.synced_at ?? null, cells_hash: before?.cells_hash ?? null }, { onConflict: "sheet,tab" });
    }
  }));
  return out;
}

/** How the copy of one sheet stands, for the line at the top of its dashboard; null when the tables are not there yet (migration 80). */
export async function copyStatus(sheet: CopiedSheet): Promise<{ tabs: number; rows: number; latest: string | null; failing: number } | null> {
  const { data, error } = await db().from("sheet_copy_tabs").select("rows_copied, synced_at, error").eq("sheet", sheet);
  if (error) return null;
  const dates = data.map((r) => r.synced_at as string | null).filter((x): x is string => !!x).sort();
  return { tabs: data.filter((r) => r.synced_at).length, rows: data.reduce((n, r) => n + Number(r.rows_copied ?? 0), 0), latest: dates[dates.length - 1] ?? null, failing: data.filter((r) => r.error).length };
}

/** This month's and last month's Sold tabs of the Sell sheet (where the AR bot writes new sales), copied now; a tab whose cells did not change writes nothing. */
export async function copyRecentSold(now = new Date()): Promise<CopyResult> {
  const { tabOrder } = await import("@/lib/sales/sold-follow");
  const m = new Date(now.getTime() + 8 * 3_600_000), thisMonth = m.getUTCFullYear() * 100 + m.getUTCMonth() + 1;
  const lastMonth = m.getUTCMonth() === 0 ? (m.getUTCFullYear() - 1) * 100 + 12 : thisMonth - 1;
  return copySheet("sell", { since: now.getTime(), maxTabs: 2, only: (tab) => [thisMonth, lastMonth].includes(tabOrder(tab)) });
}
