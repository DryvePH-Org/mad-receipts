import "server-only";
import { checkBody, checkChassis, checkFuel, checkWords, checkYear, type Checked } from "@/lib/cars/standards";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { OrcrField } from "./fields";

// The OR/CR details that are also Car Inventory boxes (src/lib/cars/sections.ts). A confirmed OR/CR fills the empty ones; a box that already
// holds a value is never overwritten by itself: a difference is a warning that Buying or Documentation settle (Docs/OCR_READER_DESIGN.md).
// The plate is never written: it is the car's identity. The history of every change is kept by the database (docs_unit_history).

type Admin = ReturnType<typeof createAdminClient>;
/** docs_units is not in the generated types: read and written untyped, as the rest of the car record code does */
const units = (admin: Admin) => (admin as unknown as SupabaseClient).from("docs_units");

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

export { units as carRecords };

/** The car's current record for a plate (as the docs_units_current view picks it), with its Car Inventory boxes. */
export async function carRecordOf(admin: Admin, plate: string): Promise<{ id: string; values: Record<string, string | null> } | null> {
  const { data } = await units(admin).select(["id", ...CAR_COLUMNS].join(", ")).eq("plate_no", plate).is("archived_at", null).order("arrival_date", { ascending: false }).order("created_at", { ascending: false }).limit(1);
  const row = (data as unknown as Record<string, string | null>[] | null)?.[0];
  if (!row) return null;
  return { id: row.id as string, values: Object.fromEntries(CAR_COLUMNS.map((c) => [c, row[c] ?? null])) };
}

/** Fills the empty Car Inventory boxes from confirmed OR/CR values that fit the car record's standards. Returns the columns filled. */
export async function fillEmptyCarFields(admin: Admin, plate: string, values: Partial<Record<OrcrField, string>>, actor: string): Promise<string[]> {
  const car = await carRecordOf(admin, plate);
  if (!car) return [];
  const patch: Record<string, string> = {};
  for (const [field, value] of Object.entries(values) as [OrcrField, string][]) {
    const column = CAR_COLUMN[field];
    const v = carValueOf(field, value);
    if (column && v !== null && !String(car.values[column] ?? "").trim()) patch[column] = v;
  }
  if (!Object.keys(patch).length) return [];
  const { error } = await units(admin).update({ ...patch, updated_by: actor, last_change_source: "orcr" }).eq("id", car.id);
  if (error) throw new Error(`Could not fill Car Inventory: ${error.message}`);
  return Object.keys(patch);
}
