import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { manilaToday } from "@/lib/dates";
import { appUrl } from "@/lib/notify";
import { carAdded, driveProblem } from "@/lib/notify/events";
import { normalizePlate } from "@/lib/rules/plate";
import { checkNewUnit, type UnitDetailsInput } from "@/lib/docsbible/add-unit";
import { addUnit, unitStatus, type AddUnitResult, type UnitStatus } from "@/lib/docsbible/add-unit-server";
import { CLASSIFICATIONS, classification as classify, LEGACY_CLASS, plateKey, text } from "@/lib/docsbible/normalize";
import { setRegisterClassification } from "@/lib/docsbible/sync";
import { readerMode, startBotScan } from "./bot-scan";
import { aboutChargerErrors, mergeAbout, parseAboutFields, type AboutField, type AboutPatch } from "./bot-about";
import { type UnitDetails } from "./details";
import { detailsFromRow, DETAIL_COLUMNS, type DetailColumns } from "./details-record";
import { afterReading, saveDetails } from "./workflow";
import { CASES, type CaseType } from "./types";
import { createAdminClient } from "@/lib/supabase/admin";
import { docsDb } from "@/lib/docsbible/review-server";
import {
  defaultDocsDeps, docsErrorText, ensureCarFolder, PLATE_INPUT, setCase as setFolderCase, staleFolderError, uploadPhoto, type DocsDeps,
} from "./service";
import { unitForFolder } from "@/lib/docsbible/unit-lookup";

// DocsBot files IN documents the same way a person does on Add Documents: addUnit (only when the plate is new),
// then ensureCarFolder + uploadPhoto for each photo, then the same scan finish as finishAddAction.
//
// Actors in this app are profile ids (uploaded_by, audit actor_id, docs_units.created_by, the history trigger).
// A name cannot be stored there. DocsBot is a switched-off profile, DOCSBOT_ACTOR_ID, created by migration
// 20261130000082_docsbot_actor.sql. Its full_name is "DocsBot", so the car page, the audit and the new-car notice
// show that name. The account is disabled and banned and has no password, so it cannot sign in.

/** The profile id document uploads from DocsBot are filed under. Must match the migration. */
export const DOCSBOT_ACTOR_ID = "00000000-0000-4000-8000-00000000d0c5";
export const DOCSBOT_ACTOR_NAME = "DocsBot";

/** One photo per request on the page, and the page queue holds 60. One request here carries the batch, so the cap is lower: the container has 1 GB. */
export const MAX_PHOTOS = 20;
/** One photo as the phone took it: an iPhone HEIC or a full-size JPEG. Each is turned into a JPEG of at most 2400 px (about 1 MB) before it is filed. */
export const MAX_PHOTO_BYTES = 30 * 1024 * 1024;
/** The whole request. Cloudflare refuses bodies over 100 MB; this stays under it. The route is left out of the session proxy, so Next's 10 MB proxy cap does not cut it. */
export const MAX_REQUEST_BYTES = 95 * 1024 * 1024;
/** Requests handled at the same time by this server: each holds its photos in memory while they are converted. */
export const MAX_AT_ONCE = 2;
let atOnce = 0;

const FIELD_MAX: Record<string, number> = {
  plate: 20, make: 120, model_variant: 160, year_model: 10, color: 120, body_type: 60, trans: 10, fuel: 40, mileage: 40,
  category: 60, classification: 40, case_type: 40, arrival_date: 20,
};

/** What DocsBot must send for a plate that is not in MAD yet. The Add Documents form instead requires color and not the transmission. */
export const BOT_REQUIRED: readonly { key: keyof UnitDetailsInput; label: string }[] = [
  { key: "make", label: "Brand" },
  { key: "model_variant", label: "Make" },
  { key: "year_model", label: "Model (year)" },
  { key: "trans", label: "Transmission" },
];

export interface BotPhoto { bytes: Uint8Array; mime: string }
export type ImageKind = "jpeg" | "png" | "webp" | "heic";
export interface FiledPhoto { name: string; drive_file_id: string }
export interface BotAddBody {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  plate?: string;
  created?: boolean;
  unit_url?: string;
  folder_url?: string | null;
  files?: FiledPhoto[];
  scan_job_id?: string | null;
  /** About the car fields this request wrote. Empty when none were sent. */
  details_saved?: AboutField[];
}

/**
 * Bearer token against DOCSBOT_API_TOKEN. Both sides are hashed first so the compare does not stop early on a shorter guess.
 * An empty token (the variable is missing) means the route is off, not that every guess is wrong.
 */
export function docsBotAuth(authorization: string | null, secret: string | undefined): "disabled" | "ok" | "unauthorized" {
  const token = secret?.trim() ?? "";
  if (!token) return "disabled";
  const given = /^Bearer\s+(\S+)/i.exec(authorization ?? "")?.[1] ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b) ? "ok" : "unauthorized";
}

/** The next `docN` label. Names already in the folder (`20261130120000_doc3.jpg`) count; anything else does not. The first photo is doc1. */
export function nextDocNo(filenames: readonly string[]): number {
  let max = 0;
  for (const name of filenames) {
    const m = /_doc(\d+)(?:\.[^.]+)?$/i.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return (Number.isSafeInteger(max) ? max : 0) + 1;
}

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

/** What the bytes are, whatever the request said: a JPEG, PNG, WebP or HEIC/HEIF photo, or null. A bot often labels a photo as a plain file. */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => bytes[i + k] === x);
  if (bytes.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (bytes.length >= 4 && at(0, 0x89, 0x50, 0x4e, 0x47)) return "png";
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  if (bytes.length >= 12 && at(4, 0x66, 0x74, 0x79, 0x70) && HEIC_BRANDS.has(String.fromCharCode(...bytes.subarray(8, 12)).toLowerCase())) return "heic";
  return null;
}

/** Why this photo cannot be filed, or null when it can. The bytes decide the type (JPEG, PNG, WebP, HEIC), not the label the request gave it. */
export function photoError(_mime: string, size: number, bytes: Uint8Array): { error: string; status: number } | null {
  if (size <= 0 || bytes.length === 0) return { error: "That photo is empty.", status: 400 };
  if (size > MAX_PHOTO_BYTES || bytes.length > MAX_PHOTO_BYTES) return { error: `That photo is over ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`, status: 413 };
  return sniffImage(bytes) ? null : { error: "That file is not a JPEG, PNG, WebP or HEIC photo.", status: 415 };
}

export interface NewUnitPlan { details: UnitDetailsInput; classification: string | null; caseType: CaseType | null }

/** The car fields for a plate that is not in MAD yet, in the same spellings the register stores. */
export function planNewUnit(input: UnitDetailsInput & { classification?: string; case_type?: string }, today: string): { ok: true; plan: NewUnitPlan } | { ok: false; errors: Record<string, string> } {
  const checked = checkNewUnit(input, today, BOT_REQUIRED);
  const errors: Record<string, string> = checked.ok ? {} : { ...checked.errors };
  let classification: string | null = null;
  if (text(input.classification) !== null) {
    const c = classify(input.classification);
    if (c.issue || !c.value || c.value === LEGACY_CLASS) errors.classification = `Choose one: ${CLASSIFICATIONS.join(", ")}.`;
    else classification = c.value;
  }
  let caseType: CaseType | null = null;
  if (text(input.case_type) !== null) {
    const v = String(input.case_type).trim().toLowerCase();
    if (!(CASES as readonly string[]).includes(v)) errors.case_type = `Choose one: ${CASES.join(", ")}.`;
    else caseType = v as CaseType;
  }
  if (!checked.ok || Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, plan: { details: input, classification, caseType } };
}

export interface BotAddDeps {
  today: () => string;
  unitStatus: (plate: string) => Promise<UnitStatus>;
  addUnit: (plate: string, details: UnitDetailsInput, actor: string, secondArrival: boolean, required: typeof BOT_REQUIRED) => Promise<AddUnitResult>;
  prepareFolder: (plate: string) => Promise<{ folderUrl: string | null; filenames: string[] }>;
  uploadOne: (plate: string, photo: BotPhoto, label: string) => Promise<{ name: string; driveFileId: string; folderUrl: string | null }>;
  setClassification: (plate: string, classification: string) => Promise<void>;
  setCase: (plate: string, caseType: CaseType) => Promise<void>;
  /** The page's set-case button also writes the register classification. Skip that when DocsBot sent its own classification. */
  setCaseClassification: (plate: string, caseType: CaseType) => Promise<void>;
  finishBatch: (plate: string) => Promise<string | null>;
  notifyNewCar: (plate: string, name: string) => void;
  revalidate: (plate: string) => void;
  reportDrive: (message: string) => void;
  /** The photo as the JPEG the page would have sent (HEIC decoded, upright, at most 2400 px). */
  toJpeg: (bytes: Uint8Array, kind: ImageKind) => Promise<Uint8Array>;
  /** The car's Electric car? answer, or "" when the plate is not in MAD yet. Read only. */
  evTypeOf: (plate: string) => Promise<"ev" | "phev" | "">;
  /** The About the car answers already saved, so a box the bot did not send is not cleared. */
  loadAbout: (plate: string) => Promise<UnitDetails>;
  /** saveDetails: the same write as Save the details, under the DocsBot actor. */
  saveAbout: (plate: string, details: UnitDetails) => Promise<void>;
}

const photoDeps = (): DocsDeps => ({ ...defaultDocsDeps(), after: undefined });

async function uploadStaffPhoto(plate: string, photo: BotPhoto, label: string): Promise<{ name: string; driveFileId: string; folderUrl: string | null }> {
  const deps = photoDeps();
  let folder = await ensureCarFolder(plate, deps, unitForFolder);
  const send = (f: typeof folder) => uploadPhoto({
    area: "in", plate: f.plate, actor: DOCSBOT_ACTOR_ID, bytes: photo.bytes, mime: photo.mime, label,
    deferRead: readerMode() === "grokbot",
  }, deps);
  let result;
  try { result = await send(folder); } catch (err) {
    if (!staleFolderError(err)) throw err;
    await deps.admin.from("unit_folders").update({ match_status: "none", folder_id: null, folder_name: null, folder_url: null, candidates: [] }).eq("plate_no", folder.plate);
    folder = await ensureCarFolder(plate, deps, unitForFolder);
    result = await send(folder);
  }
  return { name: result.filename, driveFileId: result.driveFileId, folderUrl: folder.folderUrl };
}

/** The real steps (exported for the tests of finishBatch). */
export function defaultBotAddDeps(): BotAddDeps {
  return {
    today: () => manilaToday(),
    unitStatus,
    addUnit,
    prepareFolder: async (plate) => {
      const deps = photoDeps();
      const folder = await ensureCarFolder(plate, deps, unitForFolder);
      const { data } = await deps.admin.from("folder_files").select("filename").eq("plate_no", folder.plate);
      return { folderUrl: folder.folderUrl, filenames: (data ?? []).map((r) => r.filename) };
    },
    uploadOne: uploadStaffPhoto,
    setClassification: async (plate, classification) => {
      const db = docsDb();
      const key = plateKey(plate);
      const { data } = await db.from("docs_units_current").select("id, classification").eq("plate_no", key).maybeSingle();
      if (!data || data.classification === classification) return;
      const { error } = await db.from("docs_units").update({ classification, updated_by: DOCSBOT_ACTOR_ID, last_change_source: "add" }).eq("id", data.id);
      if (error) throw new Error(`Could not save the classification: ${error.message}`);
    },
    setCase: (plate, caseType) => setFolderCase(plate, caseType, DOCSBOT_ACTOR_ID),
    setCaseClassification: (plate, caseType) => setRegisterClassification(plate, caseType, DOCSBOT_ACTOR_ID),
    // called only once at least one photo of this request was filed
    finishBatch: async (plate) => {
      const key = normalizePlate(plate);
      // upsert, not update: a car DocsBot has just added has no workflow row yet. The "scan finished" notice to DocsBot is due from now (per car).
      await createAdminClient().from("unit_workflow").upsert({ plate_no: key, scan_notified_at: null, docsbot_notice_due_at: new Date().toISOString(), docsbot_notice_attempts: 0, docsbot_notice_error: null }, { onConflict: "plate_no" });
      if (readerMode() !== "grokbot") {
        await afterReading(key).catch(() => undefined);
        await (await import("./docsbot-notice")).maybeNotifyDocsBot(key).catch(() => undefined); // read during the upload: finished now
        return null;
      }
      return (await startBotScan(key)).jobId;
    },
    notifyNewCar: (plate, name) => { after(() => carAdded(plate, name, DOCSBOT_ACTOR_ID)); },
    revalidate: (plate) => {
      const key = normalizePlate(plate);
      revalidatePath("/documents", "layout");
      revalidatePath(`/documents/${key}`);
      revalidatePath("/documents");
    },
    reportDrive: (message) => { after(() => driveProblem(message)); },
    toJpeg: async (bytes, kind) => (await import("./photo-convert")).photoToJpeg(bytes, kind),
    evTypeOf: async (plate) => {
      const { data } = await docsDb().from("docs_units_current").select("ev_type").eq("plate_no", plateKey(plate)).maybeSingle();
      return data?.ev_type === "ev" || data?.ev_type === "phev" ? data.ev_type : "";
    },
    loadAbout: async (plate) => {
      const { data } = await docsDb().from("docs_units_current").select(DETAIL_COLUMNS).eq("plate_no", plateKey(plate)).maybeSingle();
      return detailsFromRow(data as DetailColumns | null);
    },
    saveAbout: (plate, details) => saveDetails(plate, details, DOCSBOT_ACTOR_ID),
  };
}

const unitUrl = (plate: string) => appUrl(`/documents/${plate}`);

function taken(form: FormData, name: string): { value: string; error: string | null } {
  const value = String(form.get(name) ?? "").trim();
  const max = FIELD_MAX[name] ?? 120;
  return { value, error: value.length > max ? `${name} is too long.` : null };
}

function isUpload(v: FormDataEntryValue): v is File {
  return typeof v === "object" && v !== null && typeof (v as File).arrayBuffer === "function";
}

/**
 * Files the photos on the plate. A plate already in MAD is not created again and its core car fields are left as they are.
 * About the car answers that were sent are saved either way, through saveDetails. A new plate is added first (never as a second arrival).
 * The scan is the same one the page starts when the batch ends.
 */
export async function addDocumentsForBot(input: { plate: string; fields: UnitDetailsInput & { classification?: string; case_type?: string }; photos: BotPhoto[]; carName: string; about: AboutPatch; written: AboutField[] }, deps: BotAddDeps): Promise<{ status: number; body: BotAddBody }> {
  const key = plateKey(input.plate);
  const fail = (status: number, body: BotAddBody) => ({ status, body });
  let created = false;
  let detailsSaved: AboutField[] = [];
  let pendingCase: { caseType: CaseType; classification: string | null } | null = null;
  try {
    const status = await deps.unitStatus(input.plate);
    if (!status.exists) {
      const plan = planNewUnit(input.fields, deps.today());
      if (!plan.ok) return fail(400, { ok: false, error: "Some details are missing or wrong.", fields: plan.errors, plate: key });
      const added = await deps.addUnit(input.plate, plan.plan.details, DOCSBOT_ACTOR_ID, false, BOT_REQUIRED);
      if (!added.ok) {
        if (!added.exists) return fail(422, { ok: false, error: added.message, fields: added.errors, plate: key, created: false });
      } else {
        created = true;
        deps.notifyNewCar(added.plate, input.carName);
        if (plan.plan.classification) await deps.setClassification(added.plate, plan.plan.classification);
        if (plan.plan.caseType) pendingCase = { caseType: plan.plan.caseType, classification: plan.plan.classification };
      }
    }
    // After the car row exists: the same save as the page's Save the details. Omitted boxes stay, because they are filled from the row first.
    if (input.written.length) {
      const merged = mergeAbout(await deps.loadAbout(input.plate), input.about);
      await deps.saveAbout(input.plate, merged);
      detailsSaved = input.written;
    }
  } catch (err) {
    const text = docsErrorText(err);
    deps.reportDrive(text);
    if (created) deps.revalidate(key);
    return fail(422, { ok: false, error: text, plate: key, created, details_saved: detailsSaved, ...(created ? { unit_url: unitUrl(key) } : {}) });
  }

  let folderUrl: string | null = null;
  const saved: FiledPhoto[] = [];
  try {
    const prepared = await deps.prepareFolder(input.plate);
    folderUrl = prepared.folderUrl;
    // The case lives on the folder row, which exists only after the folder is found or made. A plate that was already in MAD is not reclassified.
    if (pendingCase) {
      await deps.setCase(key, pendingCase.caseType);
      if (!pendingCase.classification) await deps.setCaseClassification(key, pendingCase.caseType);
    }
    let n = nextDocNo(prepared.filenames);
    for (const photo of input.photos) {
      const up = await deps.uploadOne(input.plate, photo, `doc${n}`);
      n += 1;
      folderUrl = up.folderUrl ?? folderUrl;
      saved.push({ name: up.name, drive_file_id: up.driveFileId });
    }
  } catch (err) {
    const text = docsErrorText(err);
    deps.reportDrive(text);
    const scan = saved.length ? await deps.finishBatch(key).catch(() => null) : null;
    deps.revalidate(key);
    console.info(`[docs] bot add plate=${key} created=${created} files=${saved.length} status=failed`);
    return fail(422, { ok: false, error: text, plate: key, created, unit_url: unitUrl(key), folder_url: folderUrl, files: saved, scan_job_id: scan, details_saved: detailsSaved });
  }

  const scan = await deps.finishBatch(key).catch((err) => {
    console.warn(`[docs] bot scan failed: ${err instanceof Error ? err.message : "unknown"}`);
    return null;
  });
  deps.revalidate(key);
  console.info(`[docs] bot add plate=${key} created=${created} files=${saved.length} scan=${scan ?? "none"}`);
  return {
    status: 200,
    body: { ok: true, plate: key, created, unit_url: unitUrl(key), folder_url: folderUrl, files: saved, scan_job_id: scan, details_saved: detailsSaved },
  };
}

/** POST /api/bot/docs/add. The session proxy does not check this path; the bearer token does. */
export async function handleBotAdd(request: Request, deps: BotAddDeps = defaultBotAddDeps()): Promise<Response> {
  const auth = docsBotAuth(request.headers.get("authorization"), process.env.DOCSBOT_API_TOKEN);
  if (auth === "disabled") return Response.json({ ok: false, error: "DocsBot upload is not set up on this server." }, { status: 503 });
  if (auth === "unauthorized") return Response.json({ ok: false, error: "The DocsBot token was missing or wrong." }, { status: 401 });

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_REQUEST_BYTES) return Response.json({ ok: false, error: `The request is over ${MAX_REQUEST_BYTES / 1024 / 1024} MB. Send fewer photos at a time for the same plate.` }, { status: 413 });
  if (atOnce >= MAX_AT_ONCE) return Response.json({ ok: false, error: "DocsBot is already sending photos. Try again in a minute." }, { status: 429, headers: { "Retry-After": "30" } });
  atOnce += 1;
  try { return await handleAccepted(request, deps); } finally { atOnce -= 1; }
}

async function handleAccepted(request: Request, deps: BotAddDeps): Promise<Response> {
  const form = await request.formData().catch(() => null);
  if (!form) return Response.json({ ok: false, error: "Send the car and the photos as multipart form data." }, { status: 400 });

  const tooLong: Record<string, string> = {};
  const read = (name: string) => {
    const got = taken(form, name);
    if (got.error) tooLong[name] = got.error;
    return got.value;
  };
  const plate = read("plate");
  const fields: UnitDetailsInput & { classification?: string; case_type?: string } = {
    make: read("make"), model_variant: read("model_variant"), year_model: read("year_model"), color: read("color"),
    body_type: read("body_type") || undefined, trans: read("trans") || undefined, fuel: read("fuel") || undefined, mileage: read("mileage") || undefined,
    category: read("category") || undefined, arrival_date: read("arrival_date") || undefined, classification: read("classification") || undefined, case_type: read("case_type") || undefined,
  };
  if (Object.keys(tooLong).length) return Response.json({ ok: false, error: "Some details are too long.", fields: tooLong }, { status: 400 });
  const key = plateKey(plate);
  if (!PLATE_INPUT.test(key)) return Response.json({ ok: false, error: "Type the whole plate number, like NKF 4771." }, { status: 400 });

  const aboutRaw: Record<string, string> = {};
  for (const name of ["spare_key", "casa_maintained", "casa_when", "casa_where", "battery_when", "bought_from", "owner_no", "ev_type", "wall_charger", "portable_charger", "key_card", "charging_card", "note"] as const) {
    const value = String(form.get(name) ?? "").trim();
    if (value) aboutRaw[name] = value;
  }
  const about = parseAboutFields(aboutRaw);
  if (!about.ok) {
    const first = Object.values(about.errors)[0] ?? "Some details are missing or wrong.";
    return Response.json({ ok: false, error: first, fields: about.errors, plate: key }, { status: 400 });
  }
  const sentCharger = (["wall_charger", "portable_charger", "key_card", "charging_card"] as const).some((name) => about.written.includes(name));
  if (sentCharger && about.patch.evType !== "ev" && about.patch.evType !== "phev") {
    const current = about.patch.evType === "no" ? "" : await deps.evTypeOf(plate);
    const chargerErrors = aboutChargerErrors(about.patch, current);
    if (Object.keys(chargerErrors).length) {
      const first = Object.values(chargerErrors)[0];
      return Response.json({ ok: false, error: first, fields: chargerErrors, plate: key }, { status: 400 });
    }
  }

  const uploads = [...form.getAll("file"), ...form.getAll("files")].filter(isUpload);
  if (uploads.length === 0) return Response.json({ ok: false, error: "Choose at least one photo.", plate: key }, { status: 400 });
  if (uploads.length > MAX_PHOTOS) return Response.json({ ok: false, error: `Send at most ${MAX_PHOTOS} photos in one request. Send the rest in another request for the same plate.`, plate: key }, { status: 400 });
  if (uploads.reduce((n, f) => n + f.size, 0) > MAX_REQUEST_BYTES) return Response.json({ ok: false, error: `The photos are over ${MAX_REQUEST_BYTES / 1024 / 1024} MB together. Send fewer at a time for the same plate.`, plate: key }, { status: 413 });
  // every photo is checked and turned into the page's JPEG before anything is saved: a bad photo stops the request with nothing written
  const photos: BotPhoto[] = [];
  for (const [i, file] of uploads.entries()) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const problem = photoError(file.type, file.size || bytes.length, bytes);
    if (problem) return Response.json({ ok: false, error: `Photo ${i + 1}: ${problem.error}`, plate: key }, { status: problem.status });
    try { photos.push({ bytes: await deps.toJpeg(bytes, sniffImage(bytes)!), mime: "image/jpeg" }); }
    catch { return Response.json({ ok: false, error: `Photo ${i + 1} could not be opened as a picture. Send it again as a JPEG.`, plate: key }, { status: 415 }); }
  }

  const carName = [fields.year_model, fields.make, fields.model_variant].filter(Boolean).join(" ");
  const result = await addDocumentsForBot({ plate, fields, photos, carName, about: about.patch, written: about.written }, deps);
  return Response.json(result.body, { status: result.status });
}
