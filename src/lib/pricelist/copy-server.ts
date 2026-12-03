import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fingerprint, readTabsAtOnce, replaceTabRows } from "@/lib/dashboard/fast-copy";
import { PRICELIST_SHEET_ID } from "@/lib/dashboard/sheets";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkKey, copyRow, INVENTORY_TAB, inventoryRows, planChecks, type UnitStock } from "./copy-plan";
import { normalizeCar } from "./import";
import { allRows } from "@/lib/supabase/select-all";

// The button on Car Inventory (and the 5-minute run during the day): copies the MAD PRICE LIST's INVENTORY 2026 tab into MAD (sheet_inventory_rows, all or nothing)
// and brings the Data check up to date. A difference becomes a Data check item; the obvious ones are then settled by the sheet (auto-settle.ts: its prices win),
// the rest waits for a person.
// The comparison runs on every press (Gold Aces may have changed even when the sheet has not); the copy table is only rewritten when the sheet changed.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
const UNIT_COLS = "id, plate_no, plate_display, in_stock, stock_state, year_model, make, model_variant, color, trans, fuel, spare_key, mileage, encumbrance, arrival_date, papers_with, list_price, target_price, reprice, retarget, location, tools, stock_note, or_expiry";

export interface PriceListCopy { rows: number; rowsToCheck: number; unchanged: boolean; added: number; closed: number; open: number; /** prices Gold Aces took from the sheet, and sold cars taken off the sale list */ fromSheet?: number }

/** `whenChanged`: stop after the copy when the sheet's cells did not change (the 5-minute run: the comparison reads every car, so it runs only when needed). */
export async function copyPriceList(opts: { whenChanged?: boolean } = {}): Promise<PriceListCopy> {
  const client = db();
  const read = (await readTabsAtOnce(PRICELIST_SHEET_ID, [INVENTORY_TAB])).get(INVENTORY_TAB);
  if (!read?.rows) throw new Error(`Could not read the ${INVENTORY_TAB} tab: ${read?.error ?? "unknown"}`);
  const { rows: snap, header } = inventoryRows(read.rows);
  if (snap.length === 0) throw new Error(`The ${INVENTORY_TAB} tab has no car rows that could be read (is the PLATE NUMBER header still there?). Nothing was changed.`);
  const normalized = snap.map((r) => ({ r, ...normalizeCar(r) }));
  const copies = normalized.map((n) => copyRow(n.r, header, read.rows[n.r._row - 1] ?? []));

  // 1. the copy table, only when the sheet changed since the last copy
  const hash = fingerprint(read.rows), stamp = new Date().toISOString();
  const { data: before } = await client.from("sheet_copy_tabs").select("cells_hash, error").eq("sheet", "pricelist").eq("tab", INVENTORY_TAB).maybeSingle();
  const unchanged = before?.cells_hash === hash && !before.error;
  if (!unchanged) {
    const rows = copies.map((c) => ({ ...c.row, synced_at: stamp }));
    await replaceTabRows(client, "sheet_inventory_rows", INVENTORY_TAB, rows);
  }
  await client.from("sheet_copy_tabs").upsert({ sheet: "pricelist", tab: INVENTORY_TAB, kind: "inventory", rows_copied: copies.length, synced_at: stamp, error: null, cells_hash: hash }, { onConflict: "sheet,tab" });
  if (opts.whenChanged && unchanged) return { rows: copies.length, rowsToCheck: 0, unchanged, added: 0, closed: 0, open: -1 };

  // 2. the car records: every car on the sheet, and every car Gold Aces has in stock
  const plates = [...new Set(normalized.map((n) => n.stock?.plate).filter((p): p is string => !!p))];
  const [onSheet, inStock] = await Promise.all([
    client.from("docs_units_current").select(UNIT_COLS).in("plate_no", plates.length ? plates : ["-"]).limit(5000),
    allRows((from, to) => client.from("docs_units_current").select(UNIT_COLS).eq("in_stock", true).order("id").range(from, to)),
  ]);
  if (onSheet.error || inStock.error) throw new Error(`Could not read the car records: ${(onSheet.error ?? inStock.error)!.message}`);
  const units = new Map<string, UnitStock>();
  for (const u of [...(onSheet.data ?? []), ...(inStock.data ?? [])] as unknown as UnitStock[]) units.set(u.id, u);
  const found = planChecks(normalized, [...units.values()]);

  // 3. the Data check: new findings in; a finding already there (open, or settled by a person) is not raised again; this button's open items that no longer hold are closed
  const { data: existing, error: e1 } = await allRows((from, to) => client.from("car_sync_items").select("id, plate_no, field, list_value, docs_value, status, source").order("id").range(from, to));
  if (e1) throw new Error(`Could not read the Data check: ${e1.message}`);
  const known = new Set((existing ?? []).map((i) => checkKey({ plate: i.plate_no as string | null, field: i.field as string, listValue: i.list_value as string | null, docsValue: i.docs_value as string | null })));
  const now = new Set(found.map(checkKey));
  const fresh = found.filter((i, k) => !known.has(checkKey(i)) && found.findIndex((j) => checkKey(j) === checkKey(i)) === k);
  if (fresh.length) {
    const { error } = await client.from("car_sync_items").insert(fresh.map((i) => ({ unit_id: i.unitId, plate_no: i.plate, field: i.field, list_value: i.listValue, docs_value: i.docsValue, message: i.message, source_row: i.sourceRow || null, payload: i.payload ?? null, source: "pricelist_copy" })));
    if (error) throw new Error(`Could not add to the Data check: ${error.message}`);
  }
  const stale = (existing ?? []).filter((i) => i.status === "open" && i.source === "pricelist_copy" && !now.has(checkKey({ plate: i.plate_no as string | null, field: i.field as string, listValue: i.list_value as string | null, docsValue: i.docs_value as string | null })));
  if (stale.length) await client.from("car_sync_items").update({ status: "settled", decision: "No longer different: the price list and Gold Aces agree now", settled_at: stamp }).in("id", stale.map((i) => i.id as string)).eq("status", "open");
  const settled = await (await import("./auto-settle")).settleObvious().catch((e) => { console.warn(`[pricelist] auto-settle failed: ${e instanceof Error ? e.message : "unknown"}`); return null; }); // the sheet's prices win
  const { count } = await client.from("car_sync_items").select("id", { count: "exact", head: true }).eq("status", "open");
  return { rows: copies.length, rowsToCheck: copies.filter((c) => (c.row.problems as string[]).length).length, unchanged, added: fresh.length, closed: stale.length, open: count ?? 0, fromSheet: settled ? settled.prices + settled.offList : 0 };
}

/** When the price list was last copied, for the line on Car Inventory; null before migration 81. */
export async function priceListCopyStatus(): Promise<{ at: string | null; rows: number } | null> {
  const { data, error } = await db().from("sheet_copy_tabs").select("synced_at, rows_copied").eq("sheet", "pricelist").eq("tab", INVENTORY_TAB).maybeSingle();
  if (error) return null;
  return { at: (data?.synced_at as string | null) ?? null, rows: Number(data?.rows_copied ?? 0) };
}
