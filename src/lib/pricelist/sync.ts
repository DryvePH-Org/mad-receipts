import { parseSheetDate } from "@/lib/cars/model";
import { stateFromLegacy, stateFromStockNote } from "@/lib/cars/state";
import type { SyncField } from "./import";
import { normalizePlate } from "@/lib/rules/plate";

// Settling one row of the data check: which Docs Bible column a field is, which stock column keeps the Car Inventory's own wording,
// and what each choice does. Pure; sync-server.ts does the saving.

export const DOCS_COLUMN: Partial<Record<SyncField, string>> = {
  arrival_date: "arrival_date", model: "model_variant", color: "color", mileage: "mileage", fuel: "fuel", encumbrance: "encumbrance",
  year: "year_model", brand: "make", trans: "trans", spare_key: "spare_key", docs_code: "papers_with",
  or_expiry: "or_expiry", // one real date: the sheet's typed date ("05/2027", "3/7/27") is turned into it when it is chosen
  list_price: "list_price", target_price: "target_price", reprice: "reprice", retarget: "retarget", location: "location", tools: "tools", stock_note: "stock_note",
};

export type Choice = "list" | "docs" | "noted" | "add" | "plate";
/** A code with nothing to compare it with (or an odd value) can only be noted; two different codes can be chosen between. */
export const choicesFor = (field: SyncField, hasRecordValue = true): Choice[] => (field === "unmatched" ? ["add", "plate", "noted"] : field === "odd_value" || field === "not_on_list" || (field === "docs_code" && !hasRecordValue) ? ["noted"] : ["list", "docs", "noted"]);

export interface SettlePlan { decision: string; docsPatch?: Record<string, string | null>; /** a car that is only on the price list: make its Docs Bible row from Car Inventory row */ addUnit?: boolean; /** ...or link its price list row to this plate, which is already in Gold Aces */ linkPlate?: string }

const yy = (v: string) => { const d = v.replace(/\D/g, ""); return d.length >= 2 ? d.slice(-2) : d; };

export function planSettle(field: SyncField, choice: Choice, item: { listValue: string | null; docsValue: string | null }, input: { plate?: string } = {}): SettlePlan | { error: string } {
  if (!choicesFor(field, !!item.docsValue).includes(choice)) return { error: "That choice is not available for this item." };
  if (choice === "noted") return { decision: field === "unmatched" ? "Left out: not a car of Gold Aces" : "Noted, left as it is" };
  if (choice === "add") return { decision: "The car was added to Gold Aces from Car Inventory", addUnit: true };
  if (choice === "plate") {
    const plate = normalizePlate(input.plate);
    return plate.length >= 5 ? { decision: `Linked to the car with plate ${plate}`, linkPlate: plate } : { error: "Type the whole plate number." };
  }
  if (field === "status") {
    // an old item (before the one status): choosing a side sets the car's state to what that side said
    const side = choice === "list" ? stateFromStockNote(item.listValue, null, "2026-01-01").state : stateFromLegacy(...(String(item.docsValue ?? "").split(" / ") as [string, string]));
    if (!side) return { error: "That side has no state to copy." };
    return { decision: `The car's state is now ${side}`, docsPatch: { stock_state: side } };
  }
  const column = DOCS_COLUMN[field];
  if (!column) return { error: "That field cannot be settled here." };
  if (choice === "docs") return { decision: "The car record's value was kept" };
  if (!item.listValue) return { error: "The price list has no value to copy." };
  if (field === "or_expiry") {
    const date = parseSheetDate(item.listValue);
    return date ? { decision: "The price list's OR expiry was copied into the car record", docsPatch: { or_expiry: date } } : { error: `"${item.listValue}" is not a clear date. Change it in the car record instead.` };
  }
  return { decision: "The price list's value was copied into the car record", docsPatch: { [column]: field === "year" ? yy(item.listValue) : item.listValue } };
}
