"use server";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { copySoldInfo, type SoldInfoCopy } from "@/lib/soldinfo/copy-server";

// A guard so that pressing the button over and over cannot hammer Google (this server process only).
let running = false;

/** "Copy from the sheet now" on Sold information: reads the SOLD - FOR TRANSFER tab into MAD. No car or sale record is changed. */
export async function copySoldInfoAction(): Promise<({ ok: true } & SoldInfoCopy) | { ok: false; message: string }> {
  const user = await requireModule("soldinfo");
  if (!isAdmin(user.role)) return { ok: false, message: "Only the Super Admin and the Admins copy the sheet." };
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

