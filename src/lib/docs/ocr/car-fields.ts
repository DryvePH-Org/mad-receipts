import { checkBody, checkChassis, checkFuel, checkWords, checkYear, type Checked } from "@/lib/cars/standards";
import type { OrcrField } from "./fields";

// The OR/CR details that are also Car Inventory boxes, and each in the form the car record keeps it. Pure: analyze.ts compares with it,
// car-record.ts writes with it.

export const CAR_COLUMN: Partial<Record<OrcrField, string>> = {
  make: "make", series: "model_variant", yearModel: "year_model", color: "color", bodyType: "body_type", fuel: "fuel",
  chassisNo: "chassis_no", motorNo: "engine_no", ownerName: "reg_owner_name", validUntil: "or_expiry",
};
export const CAR_COLUMNS = Object.values(CAR_COLUMN) as string[];

const text = checkWords("value", 80);
const engine = (raw: unknown): Checked => { const v = String(raw ?? "").toUpperCase().replace(/\s+/g, ""); return /^[A-Z0-9-]{5,20}$/.test(v) ? { ok: true, value: v } : { ok: false, error: "Not an engine number." }; };
const date = (raw: unknown): Checked => (/^\d{4}-\d{2}-\d{2}$/.test(String(raw ?? "")) ? { ok: true, value: String(raw) } : { ok: false, error: "Not a date." });
const STANDARD: Record<string, (raw: unknown) => Checked> = {
  make: text, model_variant: text, color: text, reg_owner_name: text, year_model: checkYear, body_type: checkBody, fuel: checkFuel, chassis_no: checkChassis, engine_no: engine, or_expiry: date,
};

/** A paper's value in the form the car record keeps it (the year as two digits, the body type from the list...), or null when it does not fit. */
export function carValueOf(field: OrcrField, value: string): string | null {
  const column = CAR_COLUMN[field];
  if (!column || !value.trim()) return null;
  const r = STANDARD[column](value);
  return r.ok ? r.value : null;
}

