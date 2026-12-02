"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireSuper, requireModule } from "@/lib/auth";
import { isDocStage } from "@/lib/docs/bot-scan";
import { runOcrQueue } from "@/lib/docs/ocr/queue";
import { readPending } from "@/lib/docs/service";
import { BOTS, GrokbotError, grokbotMissing, sendJob, type BotName } from "@/lib/grokbot/client";
import { BOT_NAME } from "@/lib/grokbot/labels";
import { defaultGrokbotDeps } from "@/lib/grokbot/store";
import { normalizePlate } from "@/lib/rules/plate";

export type GrokbotTest = { ok: true; message: string } | { ok: false; message: string };

/** Sends a "ping" to the scanner and waits for its answer: proves the address, the key and the callback all work. Admin only. */
export async function testGrokbotAction(bot: BotName = "scan"): Promise<GrokbotTest> {
  const user = await requireSuper();
  await requireModule("sync");
  if (!(BOTS as readonly string[]).includes(bot)) return { ok: false, message: "That bot is not known." };
  const missing = grokbotMissing();
  if (missing.length) return { ok: false, message: `Not set up on this server yet: ${missing.join(", ")}.` };
  const started = Date.now();
  try {
    const { result } = await sendJob("ping", {}, defaultGrokbotDeps(), { timeoutMs: 100_000, createdBy: user.id, bot });
    const secs = Math.round((Date.now() - started) / 100) / 10;
    return result.pong === true ? { ok: true, message: `${BOT_NAME[bot]} answered in ${secs} seconds.` } : { ok: false, message: "The bot answered, but not with a pong. Check its routine." };
  } catch (err) {
    return { ok: false, message: err instanceof GrokbotError || err instanceof Error ? err.message : "The test failed." };
  }
}

/** Takes a job that has not been sent yet out of the queue. A job already with the bot cannot be cancelled. */
export async function cancelQueuedJobAction(formData: FormData): Promise<void> {
  await requireSuper();
  await requireModule("sync");
  const id = String(formData.get("id") ?? "");
  if (!/^[a-z_]{3,40}-[0-9a-f]{10}$/.test(id)) return;
  const store = defaultGrokbotDeps().store;
  const row = await store.get(id);
  if (row?.status === "queued") await store.complete(id, null, false, "Cancelled by an admin.");
  // a cancelled scan leaves its photos waiting, so they can be scanned again
  revalidatePath("/admin/sync");
}

/** Puts a car's OR and CR photos that failed back in the OCR queue (nothing else is read since the OR/CR check). */
export async function retryScanAction(formData: FormData): Promise<void> {
  await requireSuper();
  await requireModule("sync");
  const plate = normalizePlate(String(formData.get("plate") ?? ""));
  if (plate.length < 5) return;
  const stage = isDocStage(formData.get("stage")) ? (formData.get("stage") as "in" | "out" | "transfer") : "in";
  void stage; // every stage's OR and CR go through the one OCR queue now; other papers are never read
  await readPending(plate, { retryFailed: true }); // only the OR and CR that failed go back
  after(() => runOcrQueue());
  revalidatePath("/admin/sync");
}
