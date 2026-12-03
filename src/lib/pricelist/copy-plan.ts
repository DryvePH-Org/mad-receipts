import { rawRow } from "@/lib/dashboard/parse";
import { compareWithDocs, FIELD_LABELS, normalizeCar, type SnapshotRow, type StockInput, type SyncField, type SyncItem, type UnitIdentity } from "./import";
import { pesoAmount } from "@/lib/rules/money";

// The copy of the MAD PRICE LIST's INVENTORY 2026 tab, and what it says about the car records: pure. copy-server.ts reads the sheet and saves.
// Nothing here changes a car: every difference, every plate only one side has and every value that cannot be read becomes an item of the Data check.

export const INVENTORY_TAB = "INVENTORY 2026";

/** The body-type headings the cars sit under (their text is in the NO. OF DAYS column). */
const GROUPS = new Set(["HATCHBACK", "SEDAN", "CROSSOVER", "SUV/MPV", "PICK UP", "VAN", "HIGH-END/LUXURY", "MANILA UNIT TO CEBU"]);

/** A few columns of the tab have no header of their own (or Google does not show it): their names, by place, as the workbook has them. */
const UNNAMED: Record<number, string> = { 0: "DOCS", 1: "OR EXP", 2: "SPAREKEY", 3: "_D", 4: "NO. OF DAYS IN THE INVENTORY", 5: "YM", 13: "PRICE", 14: "TARGET", 15: "DATE ARRIVED", 16: "REPRICE", 17: "RE-TARGET" };

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** The car rows of the tab, as rows keyed by header, with the heading each sits under and its place in the list. A row with a car but no plate is kept too. */
export function inventoryRows(cells: string[][]): { rows: SnapshotRow[]; header: string[] } {
  const hi = cells.slice(0, 6).findIndex((r) => r.some((c) => /plate\s*number/i.test(c)));
  if (hi < 0) return { rows: [], header: [] };
  const header = cells[hi].map((c, i) => clean(c).toUpperCase() || UNNAMED[i] || "");
  const rows: SnapshotRow[] = [];
  let group: string | null = null, order = 0;
  cells.slice(hi + 1).forEach((r, k) => {
    const row: SnapshotRow = { _row: hi + k + 2 };
    header.forEach((h, i) => { const v = clean(r[i]); if (h && v) row[h] = v; });
    const heading = clean(row["NO. OF DAYS IN THE INVENTORY"]).toUpperCase();
    if (GROUPS.has(heading) && !row["PLATE NUMBER"]) { group = heading; return; }
    if (!row["PLATE NUMBER"] && !(row["BRAND"] || row["MAKE"])) return; // an empty row, or the count at the end
    order += 1;
    rows.push({ ...row, _group: group, _order: order });
  });
  return { rows, header };
}

const num = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v));
const money = (v: number | null) => (v === null ? "" : pesoAmount(v));
const same = (a: unknown, b: unknown) => clean(a).toUpperCase().replace(/[^A-Z0-9]/g, "") === clean(b).toUpperCase().replace(/[^A-Z0-9]/g, "");

/** What Gold Aces' car record holds for the stock details the price list also has. */
export interface UnitStock extends UnitIdentity {
  id: string; plate_no: string; plate_display: string | null; in_stock: boolean; stock_state: string | null;
  list_price: number | string | null; target_price: number | string | null; reprice: number | string | null; retarget: number | string | null;
  location: string | null; tools: string | null; stock_note: string | null; or_expiry: string | null;
}

const said = (field: SyncField, list: string, mad: string) => `${FIELD_LABELS[field]}: the price list sheet says "${list}", Gold Aces says "${mad}".`;

/** The stock details the price list and the car record both have and do not agree on (a blank on either side is not a difference). */
export function compareStock(s: StockInput, u: UnitStock, orText: string | null): SyncItem[] {
  const out: SyncItem[] = [];
  const add = (field: SyncField, list: string, mad: string, message?: string) => out.push({ plate: s.plate, field, listValue: list, docsValue: mad, sourceRow: s.sourceRow, message: message ?? said(field, list, mad) });
  const prices: [SyncField, number | null, number | string | null][] = [["list_price", s.listPrice, u.list_price], ["target_price", s.targetPrice, u.target_price], ["reprice", s.reprice, u.reprice], ["retarget", s.retarget, u.retarget]];
  // the price list's prices win (the owner's rule): a price Gold Aces lacks is a difference too, and a reprice or retarget only Gold Aces has (the sheet's was cleared) as well;
  // a blank list or target price on the sheet is not taken as "no price"
  for (const [field, list, mad] of prices) {
    const m = num(mad as number) === null ? null : Number(mad);
    if (list !== null && (m === null || Math.round(list) !== Math.round(m))) add(field, String(list), m === null ? "" : String(m), said(field, money(list), m === null ? "no price" : money(m)));
    else if (list === null && m !== null && (field === "reprice" || field === "retarget")) add(field, "", String(m), `${field === "reprice" ? "Reprice" : "Retarget"}: the price list has none now, Gold Aces says ${money(m)}.`);
  }
  const texts: [SyncField, string | null, string | null][] = [["location", s.location, u.location], ["tools", s.tools, u.tools], ["stock_note", s.remarks, u.stock_note]];
  for (const [field, list, mad] of texts) if (list && mad && !same(list, mad)) add(field, list, mad);
  // OR expiry: the sheet sometimes shows only the month ("05/2027"): then only the month and year are compared
  if (s.orExpiry && u.or_expiry) {
    const monthOnly = /^\d{1,2}\/\d{4}$/.test(clean(orText));
    const differs = monthOnly ? s.orExpiry.slice(0, 7) !== u.or_expiry.slice(0, 7) : s.orExpiry !== u.or_expiry;
    if (differs) add("or_expiry", orText || s.orExpiry, u.or_expiry, said("or_expiry", orText || s.orExpiry, u.or_expiry));
  }
  return out;
}

export interface CopyRowOut { row: Record<string, unknown>; stock: StockInput | null }

/** One clean row of the copy table for one car row of the sheet, with its cells as typed and what could not be read. */
export function copyRow(r: SnapshotRow, header: string[], cells: string[]): CopyRowOut {
  const { stock, skipped, issues } = normalizeCar(r);
  const t = (k: string) => clean(r[k]);
  const problems = [...(skipped === "no plate" ? ["no plate"] : []), ...issues.filter((i) => i.field === "odd_value").map((i) => i.message)];
  return {
    stock,
    row: {
      row_no: r._row, car_group: r._group ?? null, car_order: Number(r._order ?? 0), plate_no: stock?.plate ?? "", plate_display: t("PLATE NUMBER"), docs_code: t("DOCS"), spare_key: t("SPAREKEY"),
      year: t("YM"), brand: t("BRAND"), model: t("MAKE"), color: t("COLOR"), mileage: t("MILEAGE"), trans: t("TRANS"), fuel: t("FUEL"), or_expiry: stock?.orExpiry ?? null, or_expiry_text: t("OR EXP"),
      arrival_date: stock?.identity.arrived ?? null, list_price: stock?.listPrice ?? null, target_price: stock?.targetPrice ?? null, reprice: stock?.reprice ?? null, retarget: stock?.retarget ?? null,
      encumbrance: t("ENCUMBRANCE"), tools: t("TOOLS"), location: t("LOCATION"), repair_status: t("REPAIR STATUS"), remarks: t("REMARKS"), raw: rawRow(header, cells), problems,
    },
  };
}

export interface CheckItem extends SyncItem { unitId: string | null; payload?: unknown }

/**
 * Everything the Data check should hold after this copy: for each car row, its odd values, a plate Gold Aces does not have, and every difference with the car record;
 * for each car Gold Aces has in stock that the sheet does not list, one item saying so.
 */
export function planChecks(rows: { r: SnapshotRow; stock: StockInput | null; skipped?: string; issues: SyncItem[] }[], units: UnitStock[]): CheckItem[] {
  const byPlate = new Map<string, UnitStock>();
  for (const u of units) { const had = byPlate.get(u.plate_no); if (!had || (u.in_stock && !had.in_stock)) byPlate.set(u.plate_no, u); }
  const out: CheckItem[] = [];
  const listed = new Set<string>();
  for (const { r, stock, skipped, issues } of rows) {
    if (!stock) {
      if (skipped === "no plate") out.push({ plate: null, field: "odd_value", listValue: [r["YM"], r["BRAND"], r["MAKE"], r["COLOR"]].filter(Boolean).join(" "), docsValue: null, sourceRow: r._row, message: `Row ${r._row} of the price list has a car with no plate number. Add the plate in the sheet.`, unitId: null });
      continue;
    }
    listed.add(stock.plate);
    const u = byPlate.get(stock.plate);
    for (const i of issues) out.push({ ...i, unitId: u?.id ?? null });
    if (!u) { out.push({ plate: stock.plate, field: "unmatched", listValue: [stock.identity.ym, stock.identity.brand, stock.identity.make, stock.identity.color].filter(Boolean).join(" "), docsValue: null, sourceRow: stock.sourceRow, message: `${stock.plateDisplay} is on the price list but not in Gold Aces. Add it, link it to the right plate, or note it.`, unitId: null, payload: { stock } }); continue; }
    if (!u.in_stock) out.push({ plate: stock.plate, field: "odd_value", listValue: "on the price list", docsValue: u.stock_state ?? "not in stock", sourceRow: stock.sourceRow, message: `${stock.plateDisplay} is on the price list, but Gold Aces has it out of stock${u.stock_state ? ` (${u.stock_state})` : ""}. Check which one is right.`, unitId: u.id });
    for (const i of [...compareWithDocs(stock, u), ...compareStock(stock, u, clean(r["OR EXP"]) || null)]) out.push({ ...i, unitId: u.id });
  }
  for (const u of units) {
    // Car Inventory keeps the sold cars too (the Sold tile), and the cars sent to Cebu: only a car still for sale here should be on the price list
    if (!u.in_stock || listed.has(u.plate_no) || u.stock_state === "Sold" || u.stock_state === "Shipped to Cebu") continue;
    out.push({ plate: u.plate_no, field: "not_on_list", listValue: null, docsValue: u.stock_state ?? "in stock", sourceRow: 0, message: `${u.plate_display ?? u.plate_no} is in stock in Gold Aces${u.stock_state ? ` (${u.stock_state})` : ""}, but the price list does not list it. If it was sold or moved, update it in Car Inventory.`, unitId: u.id });
  }
  return out;
}

/** The key that says two items are the same finding (the same car, field and values): a finding a person already settled is not raised again. */
export const checkKey = (i: { plate: string | null; field: string; listValue: string | null; docsValue: string | null }) => [i.plate ?? "", i.field, clean(i.listValue).toUpperCase(), clean(i.docsValue).toUpperCase()].join("|");
