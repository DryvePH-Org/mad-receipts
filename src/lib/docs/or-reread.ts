import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { isDocStage, startBotScan, type DocStage } from "./bot-scan";
import { detectionsOf } from "./car";

// Once, after the scanner learned to read the OR's payment date (routine 5.6): the OR photos of the cars in stock that came back with no
// "valid until" are read again, so the OR date can be printed or worked out from the plate. Sold cars are not read again (the owner's choice).

interface Row { id: string; plate_no: string; stage: string | null; details: Json }

/** The photos to read again: an official receipt with no valid-until and no payment date, not corrected by a person. Pure. */
export function undatedOrPhotos(rows: Row[]): Row[] {
  return rows.filter((r) => {
    const details = r.details && typeof r.details === "object" && !Array.isArray(r.details) ? (r.details as Record<string, Json>) : {};
    if (details.edited === true) return false; // a person's correction is kept
    return (detectionsOf(r.details) ?? []).some((d) => d.type === "official_receipt" && !d.validUntil && !d.documentDate);
  });
}

/** Sets those photos of the cars in stock back to waiting and sends each car to the scanner. */
export async function rereadUndatedOrs(): Promise<{ cars: number; photos: number }> {
  const db = createAdminClient() as unknown as SupabaseClient;
  const { data: cars } = await db.from("docs_units_current").select("plate_no, stock_state");
  const inStock = (cars ?? []).filter((c) => c.stock_state !== "Sold").map((c) => String(c.plate_no));
  if (!inStock.length) return { cars: 0, photos: 0 };
  const { data } = await db.from("folder_files").select("id, plate_no, stage, details").eq("read_status", "done").is("archive", null).in("plate_no", inStock);
  const todo = undatedOrPhotos((data ?? []) as Row[]);
  if (!todo.length) return { cars: 0, photos: 0 };
  await db.from("folder_files").update({ read_status: "pending", read_error: null }).in("id", todo.map((r) => r.id));
  const scans = new Map<string, DocStage>(todo.map((r) => [`${r.plate_no}|${r.stage ?? "in"}`, isDocStage(r.stage) ? r.stage : "in"]));
  for (const [key, stage] of scans) await startBotScan(key.split("|")[0], undefined, undefined, stage).catch(() => undefined);
  return { cars: new Set(todo.map((r) => r.plate_no)).size, photos: todo.length };
}
