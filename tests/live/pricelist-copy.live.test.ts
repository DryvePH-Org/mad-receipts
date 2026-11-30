import { readFileSync } from "node:fs";
import { it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { checkKey, inventoryRows, planChecks, type UnitStock } from "@/lib/pricelist/copy-plan";
import { normalizeCar } from "@/lib/pricelist/import";

// A read-only dry run of "Copy from the price list now": the INVENTORY 2026 tab from a JSON file of its cells (PRICELIST_CELLS), the car records and the Data check
// from the database (read only). Prints what the button would add. Nothing is written. Run: PRICELIST_CELLS=/path/cells.json npm run test:live -- pricelist-copy
it("price list dry run", async () => {
  const cells = JSON.parse(readFileSync(process.env.PRICELIST_CELLS!, "utf8")) as string[][];
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { rows } = inventoryRows(cells);
  const normalized = rows.map((r) => ({ r, ...normalizeCar(r) }));
  const plates = normalized.map((n) => n.stock?.plate).filter((p): p is string => !!p);
  const cols = "id, plate_no, plate_display, in_stock, stock_state, year_model, make, model_variant, color, trans, fuel, spare_key, mileage, encumbrance, arrival_date, papers_with, list_price, target_price, reprice, retarget, location, tools, stock_note, or_expiry";
  const [a, b, ex] = await Promise.all([db.from("docs_units_current").select(cols).in("plate_no", plates), db.from("docs_units_current").select(cols).eq("in_stock", true).limit(5000), db.from("car_sync_items").select("plate_no, field, list_value, docs_value, status").limit(20000)]);
  if (a.error || b.error || ex.error) throw new Error((a.error ?? b.error ?? ex.error)!.message);
  const units = new Map<string, UnitStock>(); for (const u of [...a.data!, ...b.data!] as unknown as UnitStock[]) units.set(u.id, u);
  const found = planChecks(normalized, [...units.values()]);
  const known = new Set(ex.data!.map((i) => checkKey({ plate: i.plate_no, field: i.field, listValue: i.list_value, docsValue: i.docs_value })));
  const fresh = found.filter((i) => !known.has(checkKey(i)));
  console.log(`${rows.length} car rows on the sheet, ${units.size} car records looked at, ${found.length} findings, ${fresh.length} new (the rest are already in the Data check, open or settled). Open now: ${ex.data!.filter((i) => i.status === "open").length}`);
  const by = new Map<string, string[]>(); for (const i of fresh) by.set(i.field, [...(by.get(i.field) ?? []), i.message]);
  for (const [f, list] of by) console.log(`\n${f} (${list.length})\n  ${list.slice(0, 6).join("\n  ")}`);
}, 120_000);
