import { describe, expect, it } from "vitest";
import { checkKey, compareStock, inventoryRows, planChecks, type UnitStock } from "@/lib/pricelist/copy-plan";
import { normalizeCar } from "@/lib/pricelist/import";
import { choicesFor, planSettle } from "@/lib/pricelist/sync";

// the INVENTORY 2026 tab as the bridge shows it (made-up cars, the real layout: the price columns have no header of their own in Google's export)
const row = (cells: Record<number, string>) => Array.from({ length: 25 }, (_, i) => cells[i] ?? "");
const TAB = [
  row({ 0: "F" }),
  row({ 0: "DOCS", 2: "SPAREKEY", 6: "BRAND", 7: "MAKE", 8: "COLOR", 9: "MILEAGE", 10: "TRANS", 11: "FUEL", 12: "PLATE NUMBER", 18: "REMARKS", 19: "ENCUMBRANCE", 20: "TOOLS", 21: "LOCATION", 22: "REPAIR STATUS" }),
  row({ 3: "0", 4: "HATCHBACK" }),
  row({ 1: "05/2027", 3: "1", 4: "79", 5: "17", 6: "TOYOTA", 7: "WIGO E", 8: "RED", 9: "108T KMS", 10: "MT", 11: "GAS", 12: "NBU4875", 13: "₱228,000", 14: "₱215,000", 15: "9/12/26", 16: "₱228,000", 17: "₱215,000" }),
  row({ 3: "0", 4: "SEDAN" }),
  row({ 0: "C", 1: "3/7/27", 3: "1", 5: "18", 6: "LEXUS", 7: "NX300 2.0", 8: "WHITE", 10: "AT", 11: "GAS", 12: "NCQ9913", 13: "₱999,000", 14: "₱985,000", 15: "4/9/26", 18: "RESERVED - ELLA 11/29", 21: "CLEMENTE" }),
  row({ 5: "24", 6: "TOYOTA", 7: "FORTUNER", 8: "BLACK", 13: "TBA" }), // a car with no plate yet
  row({ 3: "52" }), // the count at the end
];

const unit = (o: Partial<UnitStock>): UnitStock => ({
  id: "u-" + (o.plate_no ?? "x"), plate_no: "X", plate_display: null, in_stock: true, stock_state: "Onhand", year_model: null, make: null, model_variant: null, color: null, trans: null, fuel: null, spare_key: null,
  mileage: null, encumbrance: null, arrival_date: null, papers_with: null, list_price: null, target_price: null, reprice: null, retarget: null, location: null, tools: null, stock_note: null, or_expiry: null, ...o,
});

describe("reading the INVENTORY 2026 tab", () => {
  it("finds the cars, their headings and the columns Google shows without a header", () => {
    const { rows } = inventoryRows(TAB);
    expect(rows.map((r) => [r["PLATE NUMBER"] ?? null, r._group, r._order])).toEqual([["NBU4875", "HATCHBACK", 1], ["NCQ9913", "SEDAN", 2], [null, "SEDAN", 3]]);
    const { stock } = normalizeCar(rows[0]);
    expect(stock).toMatchObject({ plate: "NBU4875", listPrice: 228000, targetPrice: 215000, reprice: 228000, retarget: 215000, orExpiry: "2027-05-01", identity: { arrived: "2026-09-12", ym: "17" } });
  });
});

describe("what goes to the Data check", () => {
  const rows = inventoryRows(TAB).rows.map((r) => ({ r, ...normalizeCar(r) }));
  it("a price that differs, or that MAD does not have, goes to the Data check (the price list wins); an OR expiry is compared by month when the sheet shows only the month", () => {
    const s = rows[0].stock!;
    expect(compareStock(s, unit({ plate_no: "NBU4875", list_price: "228000.00", target_price: 210000, or_expiry: "2027-05-15" }), "05/2027").map((i) => [i.field, i.listValue, i.docsValue]))
      .toEqual([["target_price", "215000", "210000"], ["reprice", "228000", ""], ["retarget", "215000", ""]]);
    expect(compareStock(s, unit({ plate_no: "NBU4875", list_price: 228000, target_price: 215000, reprice: 228000, retarget: 215000, or_expiry: "2027-06-15" }), "05/2027").map((i) => i.field)).toEqual(["or_expiry"]);
  });
  it("a reprice only MAD has (the sheet cleared it) is taken away; a blank list price on the sheet is not", () => {
    const s = { ...rows[0].stock!, reprice: null, retarget: null, listPrice: null };
    const items = compareStock(s, unit({ plate_no: "NBU4875", list_price: 228000, target_price: 215000, reprice: 219000, or_expiry: "2027-05-15" }), "05/2027");
    expect(items.map((i) => [i.field, i.listValue])).toEqual([["reprice", ""]]);
  });
  it("a plate MAD does not have, a car with no plate, a car MAD has out of stock, and a car in stock that the sheet does not list", () => {
    const items = planChecks(rows, [unit({ plate_no: "NCQ9913", in_stock: false, stock_state: "Sold", location: "ROSE MARY" }), unit({ plate_no: "NAA1111", plate_display: "NAA 1111" })]);
    const fields = items.map((i) => [i.plate, i.field]);
    expect(fields).toContainEqual(["NBU4875", "unmatched"]);
    expect(fields).toContainEqual([null, "odd_value"]); // the Fortuner with no plate
    expect(items.find((i) => i.plate === "NCQ9913" && i.field === "odd_value")?.message).toMatch(/out of stock \(Sold\)/);
    expect(fields).toContainEqual(["NCQ9913", "location"]);
    expect(fields).toContainEqual(["NAA1111", "not_on_list"]);
    expect(items.find((i) => i.field === "unmatched")?.payload).toMatchObject({ stock: { plate: "NBU4875" } });
  });
  it("the same finding has the same key, whatever the spacing or case", () => {
    expect(checkKey({ plate: "NBU4875", field: "location", listValue: "rose  mary", docsValue: "CLEMENTE" })).toBe(checkKey({ plate: "NBU4875", field: "location", listValue: "ROSE MARY", docsValue: "clemente" }));
  });
  it("settling a price copies the sheet's value into the car; a car not on the list can only be noted", () => {
    expect(planSettle("list_price", "list", { listValue: "228000", docsValue: "230000" })).toMatchObject({ docsPatch: { list_price: "228000" } });
    expect(planSettle("location", "docs", { listValue: "ROSE MARY", docsValue: "CLEMENTE" })).toMatchObject({ decision: "The car record's value was kept" });
    expect(choicesFor("not_on_list")).toEqual(["noted"]);
  });
});

describe("the same value written another way is not a difference", () => {
  it("mileage rounded to the thousand, fuel and transmission spellings, the state of a loan in brackets", async () => {
    const { compareWithDocs } = await import("@/lib/pricelist/import");
    const s = normalizeCar({ _row: 4, "PLATE NUMBER": "NBU4875", MILEAGE: "39T KMS", FUEL: "GAS-HYBRID", TRANS: "AT", ENCUMBRANCE: "PSBANK (PAID OFF 11/24/2026, RELEASE PENDING)" }).stock!;
    expect(compareWithDocs(s, unit({ plate_no: "NBU4875", mileage: "39,203 KM", fuel: "GAS - HYBRID", trans: "AT", encumbrance: "PSBANK" }))).toEqual([]);
    expect(compareWithDocs(s, unit({ plate_no: "NBU4875", mileage: "98 KM" })).map((i) => i.field)).toEqual(["mileage"]);
  });
});
