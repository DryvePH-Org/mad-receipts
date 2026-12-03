import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { parseSettings } from "@/lib/deal/settings";
import { appUrl } from "@/lib/notify";
import { driveProblem } from "@/lib/notify/events";
import { normalizePlate } from "@/lib/rules/plate";
import { createAdminClient } from "@/lib/supabase/admin";
import { recordHandoff } from "@/lib/docsbible/sync";
import { handoffOf, isSoldCar, type HandoffInfo } from "@/lib/transfers/handoff";
import { stepsOf, type StepKey } from "@/lib/transfers/steps";
import { uploadArchive } from "./archive";
import { docsBotAuth, MAX_AT_ONCE, MAX_PHOTO_BYTES, MAX_PHOTOS, MAX_REQUEST_BYTES, sniffImage, type ImageKind } from "./bot-add";
import { isScanning, readerMode, scheduleScan } from "./bot-scan";
import { docsErrorText, PLATE_INPUT } from "./service";
import { loadStageApprovals } from "./stage-approval";
import { handoffRules } from "./stage-server";
import type { Rule } from "./stage";
import { isTransferTag, TRANSFER_TAGS, transferProgress } from "./transfer-papers";
import { handoffUnit, type StepResult } from "./workflow";

// The Hannah bot (a Grok assistant Hannah of Documentation drives in Telegram) does on a sold car's Sale and transfer tab what a person does there:
// look the car up, add the papers back from the transfer (TransferUploader + POST /api/docs/archive kind=transfer), and press Handed off
// (handoffAction). It calls the same functions: uploadArchive, scheduleScan(..., "transfer"), handoffRules, handoffUnit, recordHandoff.
// It never writes the SOLD INFORMATION sheet: the transfer scanner's callback already queues that job when the new OR/CR are read.
//
// The actor is a switched-off profile, HANNAHBOT_ACTOR_ID, created by migration 20261203000097_hannahbot.sql ("Grokbot for Hannah").
// The token is HANNAHBOT_API_TOKEN, not DocsBot's. Staff pages do not import this file.

/** The profile id the Hannah bot's uploads and handoffs are filed under. Must match the migration. */
export const HANNAHBOT_ACTOR_ID = "00000000-0000-4000-8000-00000000a4a1";
/** The staff archive route's cap, after a photo is turned into a JPEG (a PDF is not converted). */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** The success message of handoffAction. */
export const HANDOFF_MESSAGE = "Handed off. You will be reminded every 3 days until it is marked as done.";
const NOT_LINKED = "This car has no document folder linked yet. Link its folder in Documents first.";
/** How long an Idempotency-Key is remembered. */
export const IDEMPOTENCY_MS = 24 * 60 * 60_000;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,128}$/;

let atOnce = 0;

export type BotRoute = "transfer" | "handoff";
export interface HannahCar { unitId: string | null; name: string; folder: { linked: boolean; location: string; folderUrl: string | null } | null }
export interface TransferFile { id: string; filename: string; archive_tag: string | null; read_status: string; created_at: string }
export interface UploadFile { bytes: Uint8Array; mime: string; name: string }
export interface Remembered { plate: string; status: number; body: Record<string, unknown> }

export interface HannahDeps {
  /** The car by its plate key: null when neither a folder row nor a car record has it. */
  findCar: (plate: string) => Promise<HannahCar | null>;
  isSold: (plate: string) => Promise<boolean>;
  handoff: (plate: string) => Promise<HandoffInfo | null>;
  /** The handoff button's rule (handoffRules, the same as handoffAction). */
  handoffRule: (plate: string) => Promise<Rule>;
  /** Settings' transmittal receiver, or "the receiver" as the page says. */
  receiver: () => Promise<string>;
  transferFiles: (plate: string) => Promise<TransferFile[]>;
  transferApprovedAt: (plate: string) => Promise<string | null>;
  scanning: (plate: string) => Promise<boolean>;
  /** uploadArchive with kind "transfer" under the Hannah actor. */
  upload: (plate: string, file: UploadFile, tag: string) => Promise<{ id: string; filename: string }>;
  /** The Drive id of a filed paper (uploadArchive returns only the row id and the name). */
  driveIdOf: (fileId: string) => Promise<string | null>;
  readerIsBot: () => boolean;
  scheduleTransferScan: (plate: string) => void;
  handoffUnit: (plate: string, note: string, confirmIncomplete: boolean, checked: string[] | undefined) => Promise<StepResult>;
  recordHandoff: (plate: string) => Promise<void>;
  toJpeg: (bytes: Uint8Array, kind: ImageKind) => Promise<Uint8Array>;
  recall: (route: BotRoute, key: string) => Promise<Remembered | null>;
  remember: (route: BotRoute, key: string, value: Remembered) => Promise<void>;
  revalidate: (plate: string) => void;
  reportDrive: (message: string) => void;
}

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

export function defaultHannahDeps(): HannahDeps {
  return {
    findCar: async (plate) => {
      const [{ data: folder }, { data: unit }] = await Promise.all([
        db().from("unit_folders").select("folder_id, folder_name, folder_url, location, match_status").eq("plate_no", plate).maybeSingle(),
        db().from("docs_units_current").select("id, plate_display").eq("plate_no", plate).maybeSingle(),
      ]);
      if (!folder && !unit) return null;
      return {
        unitId: (unit?.id as string | undefined) ?? null,
        name: (folder?.folder_name as string | null) || (unit?.plate_display as string | null) || plate,
        folder: folder ? { linked: !!folder.folder_id && folder.match_status === "linked", location: String(folder.location), folderUrl: (folder.folder_url as string | null) ?? null } : null,
      };
    },
    isSold: isSoldCar,
    handoff: handoffOf,
    handoffRule: async (plate) => (await handoffRules(plate)).handoff,
    // getSettings reads as the signed-in user and a bot has none, so read the saved Settings with the server key
    receiver: async () => {
      const { data } = await db().from("app_settings").select("config").eq("id", 1).maybeSingle();
      return parseSettings(data?.config).print.transmittalReceiver || "the receiver";
    },
    transferFiles: async (plate) => {
      const { data } = await db().from("folder_files").select("id, filename, archive_tag, read_status, created_at").eq("plate_no", plate).eq("archive", "transfer").order("created_at").order("filename");
      return (data ?? []) as TransferFile[];
    },
    transferApprovedAt: async (plate) => (await loadStageApprovals(plate)).transfer?.at ?? null,
    scanning: (plate) => isScanning(plate, undefined, undefined, "transfer"),
    upload: (plate, file, tag) => uploadArchive({ plate, actor: HANNAHBOT_ACTOR_ID, bytes: file.bytes, mime: file.mime, name: file.name, tag, kind: "transfer" }),
    driveIdOf: async (id) => ((await db().from("folder_files").select("drive_file_id").eq("id", id).maybeSingle()).data?.drive_file_id as string | undefined) ?? null,
    readerIsBot: () => readerMode() === "grokbot",
    scheduleTransferScan: (plate) => scheduleScan(plate, 25_000, undefined, "transfer"),
    handoffUnit: (plate, note, confirm, checked) => handoffUnit(plate, note, HANNAHBOT_ACTOR_ID, confirm, undefined, checked),
    recordHandoff: (plate) => recordHandoff(plate, "submitted", HANNAHBOT_ACTOR_ID),
    toJpeg: async (bytes, kind) => (await import("./photo-convert")).photoToJpeg(bytes, kind),
    recall: async (route, key) => {
      const { data } = await db().from("hannahbot_idempotency").select("plate_no, status, body, created_at").eq("route", route).eq("key", key).maybeSingle();
      if (!data || Date.now() - new Date(String(data.created_at)).getTime() > IDEMPOTENCY_MS) return null;
      return { plate: String(data.plate_no), status: Number(data.status), body: data.body as Record<string, unknown> };
    },
    remember: async (route, key, v) => {
      const { error } = await db().from("hannahbot_idempotency").upsert({ route, key, plate_no: v.plate, status: v.status, body: v.body, created_at: new Date().toISOString() }, { onConflict: "route,key" });
      if (error) console.warn(`[docs] hannah bot idempotency not saved: ${error.message}`);
    },
    revalidate: (plate) => {
      revalidatePath("/documents", "layout");
      revalidatePath(`/documents/${plate}`);
    },
    reportDrive: (message) => { after(() => driveProblem(message)); },
  };
}

/** The deep links into the Sale and transfer tab. `#stage-transfer` is the papers-back panel; `#transfer` only switches the tab. */
export function saleLinks(plate: string) {
  const sale = appUrl(`/documents/${plate}?tab=sale`);
  return { sale_url: sale, handoff_url: `${sale}#handoff`, transfer_url: `${sale}#stage-transfer` };
}

const json = (body: Record<string, unknown>, status: number, headers?: HeadersInit) => Response.json(body, { status, headers });
const fail = (error: string, status: number, extra: Record<string, unknown> = {}) => json({ ok: false, error, ...extra }, status);

/** The token check, the switch, and the shared limit of two requests at once for all three routes. */
async function guarded(request: Request, run: () => Promise<Response>): Promise<Response> {
  const auth = docsBotAuth(request.headers.get("authorization"), process.env.HANNAHBOT_API_TOKEN);
  if (auth === "disabled") return fail("Hannah bot is not set up on this server.", 503);
  if (auth === "unauthorized") return fail("The Hannah bot token was missing or wrong.", 401);
  if (atOnce >= MAX_AT_ONCE) return json({ ok: false, error: "The Hannah bot is already busy. Try again in a minute." }, 429, { "Retry-After": "30" });
  atOnce += 1;
  try { return await run(); } finally { atOnce -= 1; }
}

const plateOf = (raw: unknown): string | null => {
  const key = normalizePlate(String(raw ?? "").slice(0, 20));
  return PLATE_INPUT.test(key) ? key : null;
};
const BAD_PLATE = "Type the whole plate number, like NKF4771.";
const NOT_FOUND = "This plate is not in MAD.";

function idempotencyKey(request: Request): { key: string | null; bad: boolean } {
  const raw = request.headers.get("idempotency-key");
  if (raw === null) return { key: null, bad: false };
  return IDEMPOTENCY_KEY.test(raw) ? { key: raw, bad: false } : { key: null, bad: true };
}

/** A stored answer for this key: the same plate replays it, another plate is a conflict. */
async function replay(deps: HannahDeps, route: BotRoute, key: string | null, plate: string): Promise<Response | null> {
  if (!key) return null;
  const got = await deps.recall(route, key);
  if (!got) return null;
  if (got.plate !== plate) return fail("That Idempotency-Key was already used for another plate.", 409);
  return json(got.body, got.status);
}

// ---------------- GET /api/bot/docs/car ----------------

export async function lookupCar(plate: string, deps: HannahDeps): Promise<{ status: number; body: Record<string, unknown> }> {
  const car = await deps.findCar(plate);
  if (!car) return { status: 404, body: { ok: false, error: NOT_FOUND, plate } };
  const [sold, hand, rule, recipient, files, approvedAt, scanning] = await Promise.all([
    car.folder?.location === "sold" ? Promise.resolve(true) : deps.isSold(plate),
    deps.handoff(plate), deps.handoffRule(plate), deps.receiver(), deps.transferFiles(plate), deps.transferApprovedAt(plate), deps.scanning(plate).catch(() => false),
  ]);
  const dates = { handedOffAt: hand?.handedOffAt ?? null, backAt: hand?.backAt ?? null, releasedOn: hand?.releasedOn ?? null, deliveredOn: hand?.deliveredOn ?? null };
  const next: StepKey | null = stepsOf({ ...dates, stage: hand?.stage ?? null }).next;
  const progress = transferProgress(files.map((f) => f.archive_tag));
  const links = saleLinks(plate);
  return {
    status: 200,
    body: {
      ok: true, plate, unit_id: car.unitId, ...links, unit_url: links.sale_url, name: car.name,
      folder: { linked: car.folder?.linked ?? false, location: car.folder?.location ?? null, folder_url: car.folder?.folderUrl ?? null },
      sold, recipient,
      handoff: {
        next, handed_off_at: dates.handedOffAt, back_at: dates.backAt, released_on: dates.releasedOn, delivered_on: dates.deliveredOn,
        note: hand?.note ?? null, checked: hand?.checked ?? [], stage: hand?.stage ?? null,
        can_handoff: rule.allowed, cannot_handoff_reason: rule.allowed ? null : rule.reason,
      },
      papers_back: {
        ...progress,
        pending: files.filter((f) => f.read_status === "pending").length, failed: files.filter((f) => f.read_status === "failed").length,
        scanning, approved: !!approvedAt, approved_at: approvedAt,
        files: files.map((f) => ({ id: f.id, filename: f.filename, tag: f.archive_tag, read_status: f.read_status, created_at: f.created_at })),
      },
    },
  };
}

export function handleBotLookup(request: Request, deps: HannahDeps = defaultHannahDeps()): Promise<Response> {
  return guarded(request, async () => {
    const plate = plateOf(new URL(request.url).searchParams.get("plate"));
    if (!plate) return fail(BAD_PLATE, 400);
    try {
      const r = await lookupCar(plate, deps);
      return json(r.body, r.status);
    } catch (err) {
      return fail(docsErrorText(err), 422, { plate });
    }
  });
}

// ---------------- POST /api/bot/docs/transfer ----------------

function isUpload(v: FormDataEntryValue): v is File {
  return typeof v === "object" && v !== null && typeof (v as File).arrayBuffer === "function";
}
const isPdf = (b: Uint8Array) => b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d; // %PDF-

export function handleBotTransfer(request: Request, deps: HannahDeps = defaultHannahDeps()): Promise<Response> {
  return guarded(request, async () => {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_REQUEST_BYTES) return fail(`The request is over ${MAX_REQUEST_BYTES / 1024 / 1024} MB. Send fewer files at a time for the same plate.`, 413);
    const idem = idempotencyKey(request);
    if (idem.bad) return fail("The Idempotency-Key must be 1 to 128 visible characters.", 400);
    const form = await request.formData().catch(() => null);
    if (!form) return fail("Send the plate and the files as multipart form data.", 400);
    const plate = plateOf(form.get("plate"));
    if (!plate) return fail(BAD_PLATE, 400);
    const replayed = await replay(deps, "transfer", idem.key, plate);
    if (replayed) return replayed;

    const tagRaw = form.get("tag");
    const tag = tagRaw === null || String(tagRaw).trim() === "" ? "Other" : String(tagRaw).trim();
    if (!isTransferTag(tag)) return fail(`Choose one tag: ${TRANSFER_TAGS.join(", ")}.`, 400, { plate });
    const uploads = [...form.getAll("file"), ...form.getAll("files")].filter(isUpload);
    if (uploads.length === 0) return fail("Choose at least one file.", 400, { plate });
    if (uploads.length > MAX_PHOTOS) return fail(`Send at most ${MAX_PHOTOS} files in one request. Send the rest in another request for the same plate.`, 400, { plate });
    if (uploads.reduce((n, f) => n + f.size, 0) > MAX_REQUEST_BYTES) return fail(`The files are over ${MAX_REQUEST_BYTES / 1024 / 1024} MB together. Send fewer at a time for the same plate.`, 413, { plate });

    const car = await deps.findCar(plate);
    if (!car) return fail(NOT_FOUND, 404, { plate });
    if (!car.folder?.linked) return fail(NOT_LINKED, 409, { plate });

    // every file is checked and photos are turned into the page's JPEG before anything is saved: a bad file stops the request with nothing written
    const files: UploadFile[] = [];
    for (const [i, file] of uploads.entries()) {
      const n = i + 1;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length === 0) return fail(`File ${n} is empty.`, 400, { plate });
      if (file.size > MAX_PHOTO_BYTES || bytes.length > MAX_PHOTO_BYTES) return fail(`File ${n} is over ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`, 413, { plate });
      let out: UploadFile;
      if (isPdf(bytes)) out = { bytes, mime: "application/pdf", name: file.name };
      else {
        const kind = sniffImage(bytes);
        if (!kind) return fail(`File ${n} is not a JPEG, PNG, WebP or HEIC photo, or a PDF.`, 415, { plate });
        try { out = { bytes: await deps.toJpeg(bytes, kind), mime: "image/jpeg", name: file.name }; }
        catch { return fail(`File ${n} could not be opened as a picture. Send it again as a JPEG.`, 415, { plate }); }
      }
      if (out.bytes.length > MAX_FILE_BYTES) return fail(`File ${n} is over ${MAX_FILE_BYTES / 1024 / 1024} MB${out.mime === "image/jpeg" ? " even after it was made smaller" : ""}.`, 413, { plate });
      files.push(out);
    }

    const links = saleLinks(plate);
    const saved: { id: string; name: string; tag: string; drive_file_id: string | null }[] = [];
    const finish = () => {
      if (saved.length && deps.readerIsBot()) deps.scheduleTransferScan(plate); // once for the batch: the transfer scanner reads the papers together
      deps.revalidate(plate);
    };
    try {
      for (const file of files) {
        const r = await deps.upload(plate, file, tag);
        saved.push({ id: r.id, name: r.filename, tag, drive_file_id: await deps.driveIdOf(r.id).catch(() => null) });
      }
    } catch (err) {
      const text = docsErrorText(err);
      deps.reportDrive(text);
      finish();
      const body = { ok: false, error: text, plate, unit_id: car.unitId, unit_url: links.transfer_url, files: saved };
      if (saved.length && idem.key) await deps.remember("transfer", idem.key, { plate, status: 422, body });
      console.info(`[docs] hannah bot transfer plate=${plate} files=${saved.length} status=failed`);
      return json(body, 422);
    }
    finish();
    const body = { ok: true, plate, unit_id: car.unitId, unit_url: links.transfer_url, ...links, folder_url: car.folder.folderUrl, files: saved };
    if (idem.key) await deps.remember("transfer", idem.key, { plate, status: 200, body });
    console.info(`[docs] hannah bot transfer plate=${plate} files=${saved.length}`);
    return json(body, 200);
  });
}

// ---------------- POST /api/bot/docs/handoff ----------------

export function handleBotHandoff(request: Request, deps: HannahDeps = defaultHannahDeps()): Promise<Response> {
  return guarded(request, async () => {
    const idem = idempotencyKey(request);
    if (idem.bad) return fail("The Idempotency-Key must be 1 to 128 visible characters.", 400);
    const input = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Send the plate as JSON.", 400);
    const plate = plateOf(input.plate);
    if (!plate) return fail(BAD_PLATE, 400);
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > 300) return fail("The note is over 300 characters.", 400, { plate });
    if (input.checked !== undefined && !Array.isArray(input.checked)) return fail("checked must be a list of the paper keys ticked on the card.", 400, { plate });
    const checked = Array.isArray(input.checked) ? input.checked.map(String) : undefined; // handoffUnit cleans them the same way as for the card
    const confirm = input.confirm_incomplete === true;
    const replayed = await replay(deps, "handoff", idem.key, plate);
    if (replayed) return replayed;

    try {
      const car = await deps.findCar(plate);
      if (!car) return fail(NOT_FOUND, 404, { plate });
      const rule = await deps.handoffRule(plate);
      if (!rule.allowed) return fail(rule.reason ?? "This cannot be handed off yet.", 409, { plate });
      const r = await deps.handoffUnit(plate, note, confirm, checked);
      if (!r.ok) return "needsConfirm" in r ? fail("Hand off with things still open?", 409, { plate, needs_confirm: true, missing: r.missing }) : fail(r.error, 409, { plate });
      deps.revalidate(plate);
      // handoffAction records it after the answer and only warns when that fails; the handoff stands either way
      const recorded = await deps.recordHandoff(plate).then(() => true, (e) => { console.warn(`[docs] handoff record failed: ${e instanceof Error ? e.message : "unknown"}`); return false; });
      const [hand, recipient] = await Promise.all([deps.handoff(plate).catch(() => null), deps.receiver().catch(() => "the receiver")]);
      const links = saleLinks(plate);
      const body = {
        ok: true, plate, unit_id: car.unitId, unit_url: links.handoff_url, ...links, recipient,
        handed_off_at: hand?.handedOffAt ?? null, note: hand?.note ?? (note || null), register_recorded: recorded, message: HANDOFF_MESSAGE,
      };
      if (idem.key) await deps.remember("handoff", idem.key, { plate, status: 200, body });
      console.info(`[docs] hannah bot handoff plate=${plate}`);
      return json(body, 200);
    } catch (err) {
      return fail(docsErrorText(err), 422, { plate });
    }
  });
}
