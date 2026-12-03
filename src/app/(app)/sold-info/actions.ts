"use server";

import { revalidatePath } from "next/cache";
import { featureOn } from "@/lib/features";
import { requireModule, requireModuleFor } from "@/lib/auth";
import { editsTransfer, isAdmin } from "@/lib/roles";
import { normalizePlate } from "@/lib/rules/plate";
import { sendCorrection, sendSheetMessage, setSalesAgent, sheetVsMad, takeSheetValue, type Sent } from "@/lib/soldinfo/chat";
import { CORRECTABLE, type Correctable } from "@/lib/soldinfo/request-plan";
import { copySoldInfo, type SoldInfoCopy } from "@/lib/soldinfo/copy-server";
import { followSheetSteps } from "@/lib/soldinfo/steps-sync";

// A guard so that pressing the button over and over cannot hammer Google (this server process only).
let running = false;

/** "Copy from the sheet now" on Sold information: reads the SOLD - FOR TRANSFER tab into Gold Aces. No car or sale record is changed. */
export async function copySoldInfoAction(): Promise<({ ok: true } & SoldInfoCopy) | { ok: false; message: string }> {
  const user = await requireModule("soldinfo");
  if (!isAdmin(user.role)) return { ok: false, message: "Only the Super Admin and the Admins copy the sheet." };
  if (running) return { ok: false, message: "A copy is already running. Wait a moment." };
  running = true;
  try {
    const r = await copySoldInfo();
    await followSheetSteps({ apply: true }).catch(() => []); // the yellow and green rows move Gold Aces' transfer steps forward
    revalidatePath("/sold-info"); revalidatePath("/documents", "layout");
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not copy the sheet." };
  } finally { running = false; }
}

// ---------------- talking to the sheet grokbot from a car's Sale and transfer tab (Documentation and the Admins) ----------------

const plateOk = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9 -]{3,12}$/.test(v);
const transferPerson = () => requireModuleFor("transfer", editsTransfer);
const done = (plate: string) => { revalidatePath(`/documents/${normalizePlate(plate)}`); };

/** A message to the sheet grokbot in the person's own words. */
export async function sendSheetMessageAction(plate: string, text: string): Promise<Sent> {
  if (!featureOn("SOLD_SHEET_BOT")) return { ok: false, message: "The sheet bot is switched off: keep the SOLD INFORMATION sheet by hand." };
  const user = await transferPerson();
  if (!plateOk(plate) || typeof text !== "string" || text.trim().length < 3) return { ok: false, message: "Write what the grokbot should do." };
  const r = await sendSheetMessage(plate, text, { id: user.id, name: user.fullName });
  done(plate);
  return r;
}

/** The sales agent of the sale: saved in Gold Aces and written in the sheet. */
export async function setSalesAgentAction(plate: string, agent: string): Promise<Sent> {
  if (!featureOn("SOLD_SHEET_BOT")) return { ok: false, message: "The sheet bot is switched off: keep the SOLD INFORMATION sheet by hand." };
  const user = await transferPerson();
  if (!plateOk(plate) || typeof agent !== "string") return { ok: false, message: "Bad request." };
  const r = await setSalesAgent(plate, agent, { id: user.id, name: user.fullName });
  done(plate);
  return r;
}

/** A difference between the sheet and Gold Aces, settled one way or the other: the grokbot writes Gold Aces' value, or Gold Aces takes the sheet's. */
export async function settleDifferenceAction(plate: string, field: string, side: "sheet" | "mad"): Promise<Sent> {
  if (!featureOn("SOLD_SHEET_BOT")) return { ok: false, message: "The sheet bot is switched off: keep the SOLD INFORMATION sheet by hand." };
  const user = await transferPerson();
  if (!plateOk(plate) || !(CORRECTABLE as readonly string[]).includes(field) || (side !== "sheet" && side !== "mad")) return { ok: false, message: "Bad request." };
  const actor = { id: user.id, name: user.fullName }, f = field as Correctable;
  let r: Sent;
  if (side === "sheet") r = await takeSheetValue(plate, f, actor);
  else {
    const d = (await sheetVsMad(plate)).find((x) => x.field === f);
    r = d && d.mad ? await sendCorrection(plate, { [f]: f === "agreed_price" ? Number(d.mad) : d.mad }, actor) : { ok: false, message: "Gold Aces has no value for it." };
  }
  done(plate);
  return r;
}
