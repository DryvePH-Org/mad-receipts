import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { OrcrField } from "./fields";
import { CAR_COLUMN, CAR_COLUMNS, carValueOf } from "./car-fields";

export { CAR_COLUMN, carValueOf };

// The OR/CR details that are also Car Inventory boxes (src/lib/cars/sections.ts). A confirmed OR/CR fills the empty ones; a box that already
// holds a value is never overwritten by itself: a difference is a warning that Buying or Documentation settle (Docs/OCR_READER_DESIGN.md).
// The plate is never written: it is the car's identity. The history of every change is kept by the database (docs_unit_history).

type Admin = ReturnType<typeof createAdminClient>;
/** docs_units is not in the generated types: read and written untyped, as the rest of the car record code does */
const units = (admin: Admin) => (admin as unknown as SupabaseClient).from("docs_units");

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
