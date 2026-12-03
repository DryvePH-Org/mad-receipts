import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/supabase/select-all";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SyncField } from "./import";

// The Data check items the price list decides by itself (the owner's rule, 1 Dec 2026: the Google sheet wins, its prices are the repriced ones):
//   a price (list, target, reprice, retarget) that differs     → the car record takes the sheet's price
//   a car sold in Gold Aces that the price list no longer lists      → it leaves Gold Aces' sale list too (the AR bot took it off the sheet)
//   a DOCS code kept as typed (nothing to decide)              → noted
// Everything else (a model, a mileage, a plate only one side has) still waits for a person. Run after each copy of the price list.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
const PRICES: SyncField[] = ["list_price", "target_price", "reprice", "retarget"];

type Item = { id: string; unit_id: string | null; field: string; list_value: string | null; docs_value: string | null };

export async function settleObvious(): Promise<{ prices: number; offList: number; notes: number }> {
  const client = db(), now = new Date().toISOString();
  const { data: items } = await allRows<Item>((from, to) => client.from("car_sync_items").select("id, unit_id, field, list_value, docs_value").eq("status", "open").order("id").range(from, to));
  const done = async (id: string, decision: string) => { await client.from("car_sync_items").update({ status: "settled", decision, settled_at: now }).eq("id", id).eq("status", "open"); };
  const out = { prices: 0, offList: 0, notes: 0 };
  for (const i of items ?? []) {
    if (PRICES.includes(i.field as SyncField) && i.unit_id) {
      // the sheet's price, or none when the sheet cleared its reprice or retarget
      const value = i.list_value ? Number(i.list_value) : null;
      if (value !== null && !Number.isFinite(value)) continue;
      const { error } = await client.from("docs_units").update({ [i.field]: value, last_change_source: "pricelist" }).eq("id", i.unit_id);
      if (!error) { await done(i.id, value === null ? "The price list wins: cleared, as on the sheet" : `The price list wins: ₱${value.toLocaleString("en-PH")}`); out.prices++; }
    } else if (i.field === "not_on_list" && i.unit_id && i.docs_value === "Sold") {
      const { error } = await client.from("docs_units").update({ in_stock: false, last_change_source: "pricelist" }).eq("id", i.unit_id).eq("stock_state", "Sold");
      if (!error) { await done(i.id, "Sold and off the price list: taken off Gold Aces' sale list too (kept for reference)"); out.offList++; }
    } else if (i.field === "docs_code" && !i.docs_value) {
      await done(i.id, "Noted: the DOCS code is kept as typed"); out.notes++;
    }
  }
  return out;
}
