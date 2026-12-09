import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { enqueueJob, OUT_RESULT_ACTION } from "@/lib/grokbot/client";
import { defaultGrokbotDeps } from "@/lib/grokbot/store";
import { appUrl } from "@/lib/notify";
import { driveProblem, soldPapersAdded } from "@/lib/notify/events";
import { normalizePlate } from "@/lib/rules/plate";
import { createAdminClient } from "@/lib/supabase/admin";
import { markRegisterSold } from "@/lib/docsbible/sync";
import { autoSoldSheetQuietly } from "@/lib/soldinfo/auto";
import { docsBotAuth, MAX_AT_ONCE, MAX_PHOTO_BYTES, MAX_PHOTOS, MAX_REQUEST_BYTES, sniffImage, type ImageKind } from "./bot-add";
import { readerMode, scheduleScan } from "./bot-scan";
import { IDEMPOTENCY_MS, type Remembered } from "./bot-hannah";
import { lookupForSales, type LookupResult } from "./sales";
import { docsErrorText, moveToSold, PLATE_INPUT, uploadPhoto } from "./service";
import { approveStage, loadStageApprovals } from "./stage-approval";
import { outCheck } from "./stage-checks";
import { stageFor } from "./stage-server";
import type { Rule } from "./stage";

// The OUT bot (a Grok assistant in the Sales Telegram group). Staff send the photos of a sold car's OUT documents (the buyer's ID, the deed signed
// with the buyer, the physical AR) in the group with the plate or the AR number and a note; the bot files them here, the same way the OUT uploader
// on the car page does (uploadPhoto area "out", then the OUT scanner). When the scan is done, settleOut decides, for every OUT upload (the page's too):
//   - all three papers in, every photo read, nothing to check: MAD approves the OUT documents by itself, and moves the car to Sold when its IN
//     documents are approved (the "Approve and move to Sold" button);
//   - something open (a paper missing, a photo unreadable, an ID or deed that does not match the buyer): nothing is approved.
// When the photos came from Telegram, MAD then sends the bot an `out_result` job and the bot posts it in the group. Staff can answer there: the bot
// calls POST /api/bot/docs/out/confirm and MAD approves with what is open, naming who confirmed it. Or they open MAD from the link and fix it there.
//
// The actor is a switched-off profile, OUTBOT_ACTOR_ID ("OUT bot", migration 20261207000098_out_bot.sql). The token is OUTBOT_API_TOKEN.
// Spec for the bot: Docs/OUTBOT_API.md. Staff pages do not import this file.

/** The profile id the OUT bot's uploads and approvals are filed under. Must match the migration. */
export const OUTBOT_ACTOR_ID = "00000000-0000-4000-8000-0000000000b7";
/** Who the history and the page name for an approval MAD made by itself. */
export const AUTO_APPROVER = "MAD (all three papers in order)";
/** The staff OUT route's cap, after a photo is turned into a JPEG (a PDF is not converted). */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,128}$/;
const MAX_TEXT = 500;

let atOnce = 0;

// ---------------- what to do after the scan (pure) ----------------

export type OutDecision = "wait" | "approve" | "ask" | "done";
export interface OutState { missing: string[]; pending: number; failed: number; flagged: number; scanning: boolean; rule: Rule; warnings: string[] }

/** Approved already: nothing. Still reading: wait. Nothing open: approve. Anything open: a person decides. */
export function decideOut(c: OutState, approved: boolean): OutDecision {
  if (approved) return "done";
  if (c.scanning || c.pending > 0) return "wait";
  return c.rule.allowed ? "approve" : "ask";
}

/** What is open, one line each, in words the group understands. */
export function problemsOf(c: OutState): string[] {
  return [
    ...(c.missing.length ? [`Missing: ${c.missing.join(", ")}.`] : []),
    ...(c.failed ? [`${c.failed === 1 ? "1 photo" : `${c.failed} photos`} could not be read. Send a clearer photo.`] : []),
    ...c.warnings,
  ];
}

/** The OUT documents tab of a car. */
export const outUrl = (plate: string) => appUrl(`/documents/${plate}?tab=payments#stage-out`);

// ---------------- what it needs from the rest of MAD ----------------

export interface Thread { chatRef: string | null; sender: string | null; notes: string | null; told: string | null }
export interface UploadFile { bytes: Uint8Array; mime: string; name: string }
export type OutRoute = "out" | "out_confirm";

export interface OutDeps {
  /** The car's plate, as the OUT uploader checks it (a linked folder; a sale is not needed: the AR is one of the papers). */
  findCar: (plate: string) => Promise<{ ok: true; plate: string; name: string } | { ok: false; message: string }>;
  /** The plates whose sale has this AR number. */
  platesOfAr: (ar: string) => Promise<string[]>;
  state: (plate: string) => Promise<OutState>;
  approvedAt: (plate: string) => Promise<{ at: string; byName: string | null } | null>;
  outFiles: (plate: string) => Promise<number>;
  upload: (plate: string, file: UploadFile) => Promise<{ id: string; filename: string }>;
  readerIsBot: () => boolean;
  scheduleOutScan: (plate: string) => void;
  approve: (plate: string, name: string, note: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Moves the car to Sold when the rules allow it now (its IN documents approved). True when it moved. */
  moveIfReady: (plate: string) => Promise<boolean>;
  /** After an approval: the SOLD INFORMATION sheet gets the car's row (as the Approve button does). */
  soldSheet: (plate: string) => void;
  thread: (plate: string) => Promise<Thread | null>;
  saveThread: (plate: string, t: Omit<Thread, "told">) => Promise<void>;
  markTold: (plate: string, told: string) => Promise<void>;
  /** Queues the out_result job for the bot. */
  tellBot: (fields: Record<string, unknown>) => Promise<void>;
  log: (plate: string, action: string, facts: Record<string, unknown>) => Promise<void>;
  notifySales: (plate: string, name: string) => void;
  toJpeg: (bytes: Uint8Array, kind: ImageKind) => Promise<Uint8Array>;
  recall: (route: OutRoute, key: string) => Promise<Remembered | null>;
  remember: (route: OutRoute, key: string, value: Remembered) => Promise<void>;
  revalidate: (plate: string) => void;
  reportDrive: (message: string) => void;
  /** settleOut once the photos are read inline (no grokbot reader). */
  settleLater: (plate: string) => void;
}

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
/** An AR number by its digits ("No. 02516" is 2516); one with no digits by its letters. */
export const arKey = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "") || v.replace(/[^0-9a-z]/gi, "").toUpperCase();

export function defaultOutDeps(): OutDeps {
  return {
    findCar: async (plate) => {
      const r = await lookupForSales(plate, { allowNoSale: true }).catch((e): LookupResult => ({ ok: false, message: docsErrorText(e) })); // the folder is made on the way: a Drive error is told, not thrown
      if (!r.ok) return r;
      const { data } = await db().from("unit_folders").select("folder_name").eq("plate_no", r.view.plate).maybeSingle();
      return { ok: true, plate: r.view.plate, name: (data?.folder_name as string | null) || r.view.plate };
    },
    platesOfAr: async (ar) => {
      const key = arKey(ar);
      if (!key) return [];
      const { data } = await db().from("car_sale_payments").select("plate_no, ar_no").ilike("ar_no", `%${key}%`).limit(50);
      return [...new Set((data ?? []).filter((r) => arKey(String(r.ar_no ?? "")) === key).map((r) => normalizePlate(String(r.plate_no ?? ""))).filter(Boolean))];
    },
    state: (plate) => outCheck(plate),
    approvedAt: async (plate) => (await loadStageApprovals(plate)).out,
    outFiles: async (plate) => (await db().from("folder_files").select("id", { count: "exact", head: true }).eq("plate_no", plate).eq("stage", "out")).count ?? 0,
    upload: (plate, file) => uploadPhoto({ area: "out", plate, actor: OUTBOT_ACTOR_ID, bytes: file.bytes, mime: file.mime, label: "telegram", deferRead: readerMode() === "grokbot" }).then((r) => ({ id: r.fileId, filename: r.filename })),
    readerIsBot: () => readerMode() === "grokbot",
    scheduleOutScan: (plate) => scheduleScan(plate, 25_000, undefined, "out"),
    approve: (plate, name, note) => approveStage(plate, "out", { id: OUTBOT_ACTOR_ID, name }, undefined, note),
    moveIfReady: async (plate) => {
      const rule = (await stageFor(plate))?.rules.moveToSold;
      if (!rule?.allowed) return false;
      const m = await moveToSold(plate, OUTBOT_ACTOR_ID, false);
      if (m.ok) await markRegisterSold(plate, OUTBOT_ACTOR_ID).catch(() => undefined);
      return m.ok;
    },
    soldSheet: (plate) => { after(() => autoSoldSheetQuietly(plate, "new_sale", { id: OUTBOT_ACTOR_ID, name: "OUT bot" })); },
    thread: async (plate) => {
      const { data } = await db().from("out_bot_threads").select("chat_ref, sender, notes, told").eq("plate_no", plate).maybeSingle();
      return data ? { chatRef: (data.chat_ref as string | null) ?? null, sender: (data.sender as string | null) ?? null, notes: (data.notes as string | null) ?? null, told: (data.told as string | null) ?? null } : null;
    },
    saveThread: async (plate, t) => {
      const { error } = await db().from("out_bot_threads").upsert({ plate_no: plate, chat_ref: t.chatRef, sender: t.sender, notes: t.notes, told: null, updated_at: new Date().toISOString() }, { onConflict: "plate_no" });
      if (error) console.warn(`[docs] out bot thread not saved: ${error.message}`);
    },
    markTold: async (plate, told) => { await db().from("out_bot_threads").update({ told }).eq("plate_no", plate); },
    tellBot: async (fields) => { await enqueueJob(OUT_RESULT_ACTION, fields, defaultGrokbotDeps(), { plate: String(fields.plate ?? "") || null, createdBy: OUTBOT_ACTOR_ID }); },
    log: async (plate, action, facts) => { await db().from("audit_logs").insert({ actor_id: OUTBOT_ACTOR_ID, action, entity: "unit_folder", entity_id: null, after: { plate, area: "out", ...facts } }); },
    notifySales: (plate, name) => { after(() => soldPapersAdded(plate, name, OUTBOT_ACTOR_ID)); },
    toJpeg: async (bytes, kind) => (await import("./photo-convert")).photoToJpeg(bytes, kind),
    recall: async (route, key) => {
      const { data } = await db().from("hannahbot_idempotency").select("plate_no, status, body, created_at").eq("route", route).eq("key", key).maybeSingle();
      if (!data || Date.now() - new Date(String(data.created_at)).getTime() > IDEMPOTENCY_MS) return null;
      return { plate: String(data.plate_no), status: Number(data.status), body: data.body as Record<string, unknown> };
    },
    remember: async (route, key, v) => {
      const { error } = await db().from("hannahbot_idempotency").upsert({ route, key, plate_no: v.plate, status: v.status, body: v.body, created_at: new Date().toISOString() }, { onConflict: "route,key" });
      if (error) console.warn(`[docs] out bot idempotency not saved: ${error.message}`);
    },
    revalidate: (plate) => {
      revalidatePath("/documents", "layout");
      revalidatePath(`/documents/${plate}`);
    },
    reportDrive: (message) => { after(() => driveProblem(message)); },
    settleLater: (plate) => { after(() => settleOutQuietly(plate)); },
  };
}

// ---------------- after the OUT scan: approve by itself, or ask the group ----------------

/** Approves, then moves to Sold when it can, and fills the SOLD INFORMATION sheet: the same as the Approve and move to Sold button. */
async function approveNow(plate: string, name: string, note: Record<string, unknown>, deps: OutDeps): Promise<{ ok: true; moved: boolean } | { ok: false; error: string }> {
  const r = await deps.approve(plate, name, note);
  if (!r.ok) return r;
  deps.soldSheet(plate);
  const moved = await deps.moveIfReady(plate).catch(() => false);
  deps.revalidate(plate);
  return { ok: true, moved };
}

/**
 * Called when the OUT scanner's answer is in (and after an inline read). Approves when nothing is open; tells the group (when the photos came from
 * Telegram) what happened or what a person must confirm. The same result is never posted twice for one batch of photos.
 */
export async function settleOut(plateInput: string, deps: OutDeps = defaultOutDeps()): Promise<OutDecision> {
  const plate = normalizePlate(plateInput);
  const [state, approved] = await Promise.all([deps.state(plate), deps.approvedAt(plate)]);
  const decision = decideOut(state, !!approved);
  if (decision === "wait" || decision === "done") return decision;
  let status: "approved" | "approved_and_moved" | "needs_confirmation" = "needs_confirmation";
  if (decision === "approve") {
    const r = await approveNow(plate, AUTO_APPROVER, { auto: true }, deps);
    if (!r.ok) { console.warn(`[docs] out auto-approval failed for ${plate}: ${r.error}`); return "ask"; }
    status = r.moved ? "approved_and_moved" : "approved";
  }
  const thread = await deps.thread(plate);
  if (!thread) return decision; // uploaded on the page: Sales see it there
  const problems = decision === "ask" ? problemsOf(state) : [];
  const told = `${status}:${problems.join("|")}`;
  if (thread.told === told) return decision;
  await deps.tellBot({
    plate, status, problems, unit_url: outUrl(plate), chat_ref: thread.chatRef, sender: thread.sender, notes: thread.notes,
    message: status === "needs_confirmation"
      ? `${plate}: the OUT documents need a check.\n${problems.map((p) => `• ${p}`).join("\n")}\nReply to confirm it as it is, send a better photo, or open MAD: ${outUrl(plate)}`
      : `${plate}: the three OUT documents are in order and approved${status === "approved_and_moved" ? ", and the car is moved to Sold" : ""}. ${outUrl(plate)}`,
  });
  await deps.markTold(plate, told);
  return decision;
}

/** The same, but a failure is only logged: it runs after the scan answer, which must never fail because of it. */
export const settleOutQuietly = (plate: string) => settleOut(plate).then(() => undefined, (e) => console.warn(`[docs] out settle failed for ${plate}: ${e instanceof Error ? e.message : "unknown"}`));

// ---------------- the HTTP routes ----------------

const json = (body: Record<string, unknown>, status: number, headers?: HeadersInit) => Response.json(body, { status, headers });
const fail = (error: string, status: number, extra: Record<string, unknown> = {}) => json({ ok: false, error, ...extra }, status);

async function guarded(request: Request, run: () => Promise<Response>): Promise<Response> {
  const auth = docsBotAuth(request.headers.get("authorization"), process.env.OUTBOT_API_TOKEN);
  if (auth === "disabled") return fail("The OUT bot is not set up on this server.", 503);
  if (auth === "unauthorized") return fail("The OUT bot token was missing or wrong.", 401);
  if (atOnce >= MAX_AT_ONCE) return json({ ok: false, error: "The OUT bot is already busy. Try again in a minute." }, 429, { "Retry-After": "30" });
  atOnce += 1;
  try { return await run(); } finally { atOnce -= 1; }
}

const text = (v: unknown): string | null => {
  const t = typeof v === "string" ? v.trim().slice(0, MAX_TEXT) : "";
  return t || null;
};

/** The car from the plate and/or the AR number. Both given: they must be the same car. */
async function resolvePlate(plateRaw: unknown, arRaw: unknown, deps: OutDeps): Promise<{ plate: string } | { error: string; status: number }> {
  const typed = text(plateRaw) ? normalizePlate(String(plateRaw).slice(0, 20)) : null;
  if (typed && !PLATE_INPUT.test(typed)) return { error: "Type the whole plate number, like NKF4771.", status: 400 };
  const ar = text(arRaw);
  if (!typed && !ar) return { error: "Send the plate number or the AR number with the photos.", status: 400 };
  if (!ar) return { plate: typed! };
  const plates = await deps.platesOfAr(ar);
  if (typed) {
    if (plates.length && !plates.includes(typed)) return { error: `AR ${ar} belongs to ${plates.join(", ")}, not ${typed}. Check the plate or the AR number.`, status: 409 };
    return { plate: typed };
  }
  if (!plates.length) return { error: `No sale in MAD has AR ${ar}. Send the plate number instead.`, status: 404 };
  if (plates.length > 1) return { error: `AR ${ar} is on more than one car (${plates.join(", ")}). Send the plate number.`, status: 409 };
  return { plate: plates[0] };
}

function idempotencyKey(request: Request): { key: string | null; bad: boolean } {
  const raw = request.headers.get("idempotency-key");
  if (raw === null) return { key: null, bad: false };
  return IDEMPOTENCY_KEY.test(raw) ? { key: raw, bad: false } : { key: null, bad: true };
}
async function replay(deps: OutDeps, route: OutRoute, key: string | null, plate: string): Promise<Response | null> {
  if (!key) return null;
  const got = await deps.recall(route, key);
  if (!got) return null;
  if (got.plate !== plate) return fail("That Idempotency-Key was already used for another plate.", 409);
  return json(got.body, got.status);
}

function isUpload(v: FormDataEntryValue): v is File {
  return typeof v === "object" && v !== null && typeof (v as File).arrayBuffer === "function";
}
const isPdf = (b: Uint8Array) => b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d; // %PDF-

/** What is open on the OUT documents, for the bot's answers and the status route. */
async function statusBody(plate: string, deps: OutDeps): Promise<Record<string, unknown>> {
  const [state, approved] = await Promise.all([deps.state(plate), deps.approvedAt(plate)]);
  return {
    plate, unit_url: outUrl(plate), approved: !!approved, approved_at: approved?.at ?? null, approved_by: approved?.byName ?? null,
    reading: state.scanning || state.pending > 0, missing: state.missing, problems: problemsOf(state), can_approve_by_itself: !approved && state.rule.allowed,
  };
}

// POST /api/bot/docs/out: photos of the OUT documents, with the plate or the AR number, a note, who sent them and where (chat_ref)
export function handleOutUpload(request: Request, deps: OutDeps = defaultOutDeps()): Promise<Response> {
  return guarded(request, async () => {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) return fail(`The request is over ${MAX_REQUEST_BYTES / 1024 / 1024} MB. Send fewer photos at a time.`, 413);
    const idem = idempotencyKey(request);
    if (idem.bad) return fail("The Idempotency-Key must be 1 to 128 visible characters.", 400);
    const form = await request.formData().catch(() => null);
    if (!form) return fail("Send the plate or the AR number and the photos as multipart form data.", 400);
    const resolved = await resolvePlate(form.get("plate"), form.get("ar_number"), deps);
    if ("error" in resolved) return fail(resolved.error, resolved.status);
    const replayed = await replay(deps, "out", idem.key, resolved.plate);
    if (replayed) return replayed;

    const uploads = [...form.getAll("file"), ...form.getAll("files")].filter(isUpload);
    const plateHint = { plate: resolved.plate };
    if (uploads.length === 0) return fail("Send at least one photo.", 400, plateHint);
    if (uploads.length > MAX_PHOTOS) return fail(`Send at most ${MAX_PHOTOS} photos at a time.`, 400, plateHint);
    if (uploads.reduce((n, f) => n + f.size, 0) > MAX_REQUEST_BYTES) return fail(`The photos are over ${MAX_REQUEST_BYTES / 1024 / 1024} MB together. Send fewer at a time.`, 413, plateHint);

    const car = await deps.findCar(resolved.plate);
    if (!car.ok) return fail(car.message, 409, plateHint);
    const plate = car.plate;
    const approved = await deps.approvedAt(plate);
    if (approved) return fail(`The OUT documents of ${plate} are already approved (${approved.byName ?? "someone"}). Ask Sales to remove a wrong photo in MAD.`, 409, { plate, unit_url: outUrl(plate) });

    // every file is checked and photos are turned into the page's JPEG before anything is saved: a bad file stops the request with nothing written
    const files: UploadFile[] = [];
    for (const [i, file] of uploads.entries()) {
      const n = i + 1;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length === 0) return fail(`Photo ${n} is empty.`, 400, { plate });
      if (bytes.length > MAX_PHOTO_BYTES) return fail(`Photo ${n} is over ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`, 413, { plate });
      let out: UploadFile;
      if (isPdf(bytes)) out = { bytes, mime: "application/pdf", name: file.name };
      else {
        const kind = sniffImage(bytes);
        if (!kind) return fail(`Photo ${n} is not a JPEG, PNG, WebP or HEIC photo, or a PDF.`, 415, { plate });
        try { out = { bytes: await deps.toJpeg(bytes, kind), mime: "image/jpeg", name: file.name }; }
        catch { return fail(`Photo ${n} could not be opened. Send it again as a normal photo.`, 415, { plate }); }
      }
      if (out.bytes.length > MAX_FILE_BYTES) return fail(`Photo ${n} is over ${MAX_FILE_BYTES / 1024 / 1024} MB even after it was made smaller.`, 413, { plate });
      files.push(out);
    }

    const sender = text(form.get("sender")), notes = text(form.get("notes")), chatRef = text(form.get("chat_ref")), arNumber = text(form.get("ar_number"));
    const saved: { id: string; name: string }[] = [];
    const finish = async () => {
      if (!saved.length) return;
      await deps.saveThread(plate, { chatRef, sender, notes });
      await deps.log(plate, "docs.out_bot_sent", { count: saved.length, sender, notes, arNumber });
      if (deps.readerIsBot()) deps.scheduleOutScan(plate); else deps.settleLater(plate); // once for the batch: the OUT scanner reads the photos together
      deps.notifySales(plate, car.name);
      deps.revalidate(plate);
    };
    try {
      for (const file of files) { const r = await deps.upload(plate, file); saved.push({ id: r.id, name: r.filename }); }
    } catch (err) {
      const message = docsErrorText(err);
      deps.reportDrive(message);
      await finish();
      const body = { ok: false, error: message, plate, unit_url: outUrl(plate), files: saved };
      if (saved.length && idem.key) await deps.remember("out", idem.key, { plate, status: 422, body });
      console.info(`[docs] out bot upload plate=${plate} files=${saved.length} status=failed`);
      return json(body, 422);
    }
    await finish();
    const body = {
      ok: true, plate, name: car.name, unit_url: outUrl(plate), files: saved,
      message: `Saved ${saved.length === 1 ? "1 photo" : `${saved.length} photos`} for ${plate}. The OUT scanner reads them in about a minute; MAD sends the result here.`,
    };
    if (idem.key) await deps.remember("out", idem.key, { plate, status: 200, body });
    console.info(`[docs] out bot upload plate=${plate} files=${saved.length}`);
    return json(body, 200);
  });
}

// GET /api/bot/docs/out?plate=… (or ar_number=…): what is open on the OUT documents
export function handleOutStatus(request: Request, deps: OutDeps = defaultOutDeps()): Promise<Response> {
  return guarded(request, async () => {
    const q = new URL(request.url).searchParams;
    const resolved = await resolvePlate(q.get("plate"), q.get("ar_number"), deps);
    if ("error" in resolved) return fail(resolved.error, resolved.status);
    try {
      const car = await deps.findCar(resolved.plate);
      if (!car.ok) return fail(car.message, 404, { plate: resolved.plate });
      return json({ ok: true, name: car.name, ...(await statusBody(car.plate, deps)) }, 200);
    } catch (err) {
      return fail(docsErrorText(err), 422, { plate: resolved.plate });
    }
  });
}

// POST /api/bot/docs/out/confirm: a person in the group confirms the OUT documents as they are (JSON: plate or ar_number, confirmed_by, note)
export function handleOutConfirm(request: Request, deps: OutDeps = defaultOutDeps()): Promise<Response> {
  return guarded(request, async () => {
    const idem = idempotencyKey(request);
    if (idem.bad) return fail("The Idempotency-Key must be 1 to 128 visible characters.", 400);
    const input = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Send the plate and who confirmed it as JSON.", 400);
    const resolved = await resolvePlate(input.plate, input.ar_number, deps);
    if ("error" in resolved) return fail(resolved.error, resolved.status);
    const who = text(input.confirmed_by);
    if (!who) return fail("Say who confirmed it (confirmed_by: their name in the group).", 400, { plate: resolved.plate });
    const note = text(input.note);
    const replayed = await replay(deps, "out_confirm", idem.key, resolved.plate);
    if (replayed) return replayed;

    try {
      const car = await deps.findCar(resolved.plate);
      if (!car.ok) return fail(car.message, 404, { plate: resolved.plate });
      const plate = car.plate;
      const approved = await deps.approvedAt(plate);
      if (approved) return fail(`The OUT documents of ${plate} are already approved (${approved.byName ?? "someone"}).`, 409, { plate, unit_url: outUrl(plate) });
      if (!(await deps.outFiles(plate))) return fail(`There are no OUT photos for ${plate} yet. Send the photos first.`, 409, { plate });
      const state = await deps.state(plate);
      if (state.scanning || state.pending > 0) return fail(`The OUT scanner is still reading the photos of ${plate}. Wait for its result, then confirm.`, 409, { plate });
      const open = state.rule.allowed ? null : state.rule.reason;
      const r = await approveNow(plate, `OUT bot (confirmed by ${who} in Telegram)`, { confirmedBy: who, note, open }, deps);
      if (!r.ok) return fail(r.error, 422, { plate });
      await deps.markTold(plate, "confirmed");
      const body = {
        ok: true, plate, unit_url: outUrl(plate), moved_to_sold: r.moved, confirmed_by: who, open: problemsOf(state),
        message: `${plate}: the OUT documents are approved, confirmed by ${who}${r.moved ? ", and the car is moved to Sold" : ""}.`,
      };
      if (idem.key) await deps.remember("out_confirm", idem.key, { plate, status: 200, body });
      console.info(`[docs] out bot confirm plate=${plate}`);
      return json(body, 200);
    } catch (err) {
      return fail(docsErrorText(err), 422, { plate: resolved.plate });
    }
  });
}
