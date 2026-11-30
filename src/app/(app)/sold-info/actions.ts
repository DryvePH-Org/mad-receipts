"use server";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/auth";
import { copySoldInfo, type SoldInfoCopy } from "@/lib/soldinfo/copy-server";
import { createSoldSheetRequest, sendSoldSheetRequest } from "@/lib/soldinfo/requests";

// A guard so that pressing the button over and over cannot hammer Google (this server process only).
let running = false;

/** "Copy from the sheet now" on Sold information: reads the SOLD - FOR TRANSFER tab into MAD. No car or sale record is changed. */
export async function copySoldInfoAction(): Promise<({ ok: true } & SoldInfoCopy) | { ok: false; message: string }> {
  await requireModule("soldinfo");
  if (running) return { ok: false, message: "A copy is already running. Wait a moment." };
  running = true;
  try {
    const r = await copySoldInfo();
    revalidatePath("/sold-info"); revalidatePath("/documents", "layout");
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not copy the sheet." };
  } finally { running = false; }
}

/** Step 1 of sending papers to the sheet grokbot: what happened, for which car, and what the person knows (the photos follow, one by one). */
export async function createSoldSheetRequestAction(input: Record<string, unknown>): Promise<{ ok: true; id: string; plate: string } | { ok: false; errors: Record<string, string> }> {
  const user = await requireModule("soldinfo");
  return createSoldSheetRequest(input, user.id);
}

/** Step 3: the photos are in; send the request to the sheet grokbot. */
export async function sendSoldSheetRequestAction(id: string): Promise<{ ok: true; waiting: boolean } | { ok: false; error: string }> {
  const user = await requireModule("soldinfo");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "That request was not found." };
  const r = await sendSoldSheetRequest(id, user.fullName ?? null);
  if (r.ok) { revalidatePath("/sold-info"); revalidatePath("/documents", "layout"); }
  return r.ok ? { ok: true, waiting: r.waiting } : r;
}
