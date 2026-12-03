import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { allRows } from "@/lib/supabase/select-all";

export interface RegisterCar { plate: string; year: string; makeType: string; color: string; status: "Available" | "Reserved" | "Sold" }

/**
 * Every car of Gold Aces that is not on the sale list (sold before, or only in Car documents): a receipt can be made for any of them. The sale list's own cars
 * come from the inventory; these are the rest, so no car of Car documents is missing from the picker.
 */
export async function registerCarsOffTheList(onList: ReadonlySet<string>): Promise<RegisterCar[]> {
  const db = createAdminClient() as unknown as SupabaseClient;
  const { data } = await allRows<Record<string, unknown>>((from, to) => db.from("docs_units_current").select("plate_no, year_model, make, model_variant, color, stock_state").order("id").range(from, to));
  return (data ?? []).filter((u) => !onList.has(String(u.plate_no))).map((u) => ({
    plate: String(u.plate_no), year: String(u.year_model ?? ""), makeType: [u.make, u.model_variant].filter(Boolean).join(" "), color: String(u.color ?? ""),
    status: u.stock_state === "Sold" ? "Sold" : u.stock_state === "Reserved" ? "Reserved" : "Available",
  }));
}
