"use server";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/auth";
import { editsCars, editsPapers } from "@/lib/roles";
import { copyPriceList, type PriceListCopy } from "@/lib/pricelist/copy-server";

// A guard so that pressing the button over and over cannot hammer Google (this server process only).
let running = false;

/** "Copy from the price list now" on Car Inventory: whoever edits the cars or their papers. Changes no car; the Data check gets what differs. */
export async function copyPriceListAction(): Promise<({ ok: true } & PriceListCopy) | { ok: false; message: string }> {
  const user = await requireModule("cars");
  if (!editsCars(user.role) && !editsPapers(user.role)) return { ok: false, message: "Only the Admins, Sales, Buying and Documentation can copy the price list." };
  if (running) return { ok: false, message: "A copy is already running. Wait a moment." };
  running = true;
  try {
    const r = await copyPriceList();
    revalidatePath("/cars"); revalidatePath("/data-check");
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not copy the price list." };
  } finally { running = false; }
}
