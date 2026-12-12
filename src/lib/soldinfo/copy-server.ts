import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fingerprint, readTabsAtOnce, replaceTabRows } from "@/lib/dashboard/fast-copy";
import { parseSheetDate } from "@/lib/cars/model";
import { SOLD_INFO_SHEET_ID } from "@/lib/dashboard/sheets";
import { createAdminClient } from "@/lib/supabase/admin";
import { SOLD_INFO_TAB, soldInfoRows, type SoldInfoState } from "./parse";
import { allRows } from "@/lib/supabase/select-all";

// The button on Sold Information: copies the SOLD INFORMATION sheet's SOLD - FOR TRANSFER tab into MAD (sheet_sold_info_rows, all or nothing).
// The sheet grokbot writes the sheet; MAD only reads it. No car or sale record is changed by the copy.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

export interface SoldInfoCopy { rows: number; rowsToCheck: number; unchanged: boolean; colorsKnown: boolean }

export async function copySoldInfo(): Promise<SoldInfoCopy> {
  const client = db();
  const read = (await readTabsAtOnce(SOLD_INFO_SHEET_ID, [SOLD_INFO_TAB], { colors: true })).get(SOLD_INFO_TAB);
  if (!read?.rows) throw new Error(`Could not read the ${SOLD_INFO_TAB} tab: ${read?.error ?? "unknown"}`);
  const parsed = soldInfoRows(read.rows, read.colors ?? []);
  if (parsed.length === 0) throw new Error(`The ${SOLD_INFO_TAB} tab has no car rows that could be read (is the PLATE header still in column E?). Nothing was changed.`);
  // a row that only changed colour (released, transferred) is a change too
  const hash = fingerprint([...read.rows, ...(read.colors ? [read.colors] : [])]), stamp = new Date().toISOString();
  const { data: before } = await client.from("sheet_copy_tabs").select("cells_hash, error").eq("sheet", "soldinfo").eq("tab", SOLD_INFO_TAB).maybeSingle();
  const unchanged = before?.cells_hash === hash && !before.error;
  if (!unchanged) await replaceTabRows(client, "sheet_sold_info_rows", SOLD_INFO_TAB, parsed.map((p) => ({ ...p.row, synced_at: stamp })));
  await client.from("sheet_copy_tabs").upsert({ sheet: "soldinfo", tab: SOLD_INFO_TAB, kind: "for_transfer", rows_copied: parsed.length, synced_at: stamp, error: null, cells_hash: hash }, { onConflict: "sheet,tab" });
  return { rows: parsed.length, rowsToCheck: parsed.filter((p) => (p.row.problems as string[]).length).length, unchanged, colorsKnown: !!read.colors?.length };
}

export interface SoldInfoView {
  rowNo: number; month: string | null; state: SoldInfoState; color: string; plate: string; agent: string; car: string; agreedPrice: number | null; dateSold: string | null;
  buyer: string; contact: string; buyerAddress: string; owner: string; crOffice: string; latestOr: string; /** the OR's expiry as a date: the car record's OR expiry, else the sheet's LATEST OR (S) when it reads as a date */ orExpiry: string | null; chassis: string; engine: string; liaison: string; liaisonStatus: string;
  remarks: string; daily: string; next: string; needToDo: string; problems: string[]; raw: Record<string, string>;
}

const COLS = "row_no, month_block, state, row_color, plate_no, sales_agent, year, make, model, color, agreed_price, date_sold, buyer, buyer_contact, buyer_address, registered_owner, cr_office, latest_or, chassis_no, engine_no, liaison, liaison_status, remarks, daily_remarks, next_procedure, need_to_do, problems, raw";
type Row = Record<string, unknown>;
/** The month a row belongs to: its date sold (the sheet stopped writing month headings after June 2026), else the heading it sits under. */
const monthOf = (sold: string | null, block: string | null) => (sold ? new Date(`${sold.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) : block);
const view = (r: Row, carOr?: string | null): SoldInfoView => ({
  rowNo: Number(r.row_no), month: monthOf((r.date_sold as string | null) ?? null, (r.month_block as string | null) ?? null), state: r.state as SoldInfoState, color: String(r.row_color ?? ""), plate: String(r.plate_no ?? ""), agent: String(r.sales_agent ?? ""),
  car: [r.year, r.make, r.model, r.color].map((x) => String(x ?? "").trim()).filter(Boolean).join(" "), agreedPrice: r.agreed_price === null ? null : Number(r.agreed_price), dateSold: (r.date_sold as string | null) ?? null,
  buyer: String(r.buyer ?? ""), contact: String(r.buyer_contact ?? ""), buyerAddress: String(r.buyer_address ?? ""), owner: String(r.registered_owner ?? ""), crOffice: String(r.cr_office ?? ""),
  latestOr: String(r.latest_or ?? ""), orExpiry: carOr?.slice(0, 10) || parseSheetDate(String(r.latest_or ?? "")), chassis: String(r.chassis_no ?? ""), engine: String(r.engine_no ?? ""), liaison: String(r.liaison ?? ""), liaisonStatus: String(r.liaison_status ?? ""),
  remarks: String(r.remarks ?? ""), daily: String(r.daily_remarks ?? ""), next: String(r.next_procedure ?? ""), needToDo: String(r.need_to_do ?? ""), problems: (r.problems as string[]) ?? [], raw: (r.raw as Record<string, string>) ?? {},
});

/** Every copied row, newest first, and when the tab was last copied; null before migration 83. */
export async function loadSoldInfo(): Promise<{ rows: SoldInfoView[]; copiedAt: string | null } | null> {
  const client = db();
  const [{ data, error }, { data: state }, { data: cars }] = await Promise.all([
    allRows((from, to) => client.from("sheet_sold_info_rows").select(COLS).order("row_no", { ascending: false }).order("row_no").range(from, to)),
    client.from("sheet_copy_tabs").select("synced_at").eq("sheet", "soldinfo").eq("tab", SOLD_INFO_TAB).maybeSingle(),
    allRows<{ plate_no: string; or_expiry: string | null }>((from, to) => client.from("docs_units_current").select("plate_no, or_expiry").not("or_expiry", "is", null).order("id").range(from, to)), // the car's own OR date wins over the sheet's typed one
  ]);
  if (error) return null;
  const orOf = new Map((cars ?? []).map((c) => [c.plate_no, c.or_expiry]));
  return { rows: (data ?? []).map((r) => view(r as Row, orOf.get(String((r as Row).plate_no ?? "")))), copiedAt: (state?.synced_at as string | null) ?? null };
}

/** The sheet's row(s) for one car, newest first (a car sold twice has two). */
export async function soldInfoOf(plate: string): Promise<SoldInfoView[]> {
  const { data, error } = await db().from("sheet_sold_info_rows").select(COLS).eq("plate_no", plate).order("row_no", { ascending: false });
  return error ? [] : (data ?? []).map((r) => view(r as Row));
}
