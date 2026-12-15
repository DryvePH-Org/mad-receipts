import "server-only";
import { isReceiptFile } from "./receipt-names";
import { normalizePlate } from "@/lib/rules/plate";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { GroqError } from "@/lib/voice/groq";
import { buildCar, detectionsOf, rotationOf, toInput, type Car, type FileRow, type FolderRow } from "./car";
import { docsBridge, plateOfFolderName, type DocsBridge, type DriveFolder, type Root } from "./bridge";
import { fullYear } from "@/lib/inventory/year";
import type { InventoryUnit } from "@/lib/inventory/types";
import { fakeReading, readDocument, ReaderError, type Reading } from "./reader";
import { DOC_TYPES, type CaseType, type DocType } from "./types";
import { hasWarning } from "./stage";
import { manilaToday } from "@/lib/dates";
import { nextOrExpiry, OR_SOURCES, orFromPapers } from "./or-from-papers";

type Admin = ReturnType<typeof createAdminClient>;
export interface DocsDeps {
  bridge: DocsBridge; read: (image: { base64: string; mime: string }, filename: string, plate: string) => Promise<Reading>; admin: Admin;
  /** runs when the last waiting photo of a car has been read (tells the staff on Telegram); a failure here never matters */
  after?: (plate: string) => Promise<void>;
}

export const defaultDocsDeps = (): DocsDeps => ({
  bridge: docsBridge(),
  read: (image, filename, plate) => (process.env.DOCS_FAKE_READER === "1" ? Promise.resolve(fakeReading(filename, plate)) : readDocument(image)),
  admin: createAdminClient(),
  after: (plate) => import("./workflow").then((m) => m.afterReading(plate)),
});

/** Big enough to read small print, small enough to be quick and cheap to send. */
const PREVIEW_SIZE = 1200;
export const READ_AT_ONCE = 3;
const READABLE = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/;

/** A message staff can act on, from whatever went wrong in Drive or with the reader. */
export function docsErrorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/Unknown action/i.test(message)) return "The Google Apps Script is still the old version. Paste the new Code.gs, set the DOC_AVAILABLE_ID and DOC_SOLD_ID properties, and deploy a new version.";
  if (/Set the DOC_/i.test(message)) return message;
  if (/Could not reach|did not answer/i.test(message)) return message;
  if (err instanceof GroqError || err instanceof ReaderError) return err.message;
  return message.replace(/\s+/g, " ").trim().slice(0, 300) || "Something went wrong with the documents folder.";
}

// ---------------- folders ----------------

/** The sale recorded for a plate (by hand or from the sold list), when the car has no AR: its buyer is who the sold papers are for. */
export async function saleOfPlate(admin: Admin, plate: string): Promise<{ id: string; buyer: string | null } | null> {
  const { data } = await (admin as unknown as SupabaseClient).from("car_sales").select("id, buyer").eq("plate_no", plate).neq("stage", "cancelled").eq("is_reference", false).order("sold_on", { ascending: false }).limit(1);
  const row = (data as { id: string; buyer: string | null }[] | null)?.[0];
  return row ? { id: row.id, buyer: row.buyer } : null;
}

async function dealInfo(admin: Admin, dealId: string | null, plate?: string): Promise<{ buyerName: string | null; hasReceipt: boolean; linked?: boolean }> {
  if (!dealId) {
    const sale = plate ? await saleOfPlate(admin, plate).catch(() => null) : null;
    return sale ? { buyerName: sale.buyer, hasReceipt: false, linked: true } : { buyerName: null, hasReceipt: false };
  }
  const [{ data: deal }, { count }] = await Promise.all([
    admin.from("deals").select("buyer_name").eq("id", dealId).maybeSingle(),
    admin.from("receipts").select("id", { count: "exact", head: true }).eq("deal_id", dealId).in("status", ["pending", "approved"]),
  ]);
  return { buyerName: deal?.buyer_name ?? null, hasReceipt: (count ?? 0) > 0 };
}

export async function loadCar(plate: string, deps: Pick<DocsDeps, "admin"> = { admin: createAdminClient() }): Promise<Car | null> {
  const key = normalizePlate(plate);
  const { data: folder } = await deps.admin.from("unit_folders").select("*").eq("plate_no", key).maybeSingle();
  if (!folder) return null;
  const { data: files } = await deps.admin.from("folder_files").select("*").eq("plate_no", key).order("created_at").order("filename");
  return buildCar(folder, files ?? [], await dealInfo(deps.admin, folder.deal_id, key));
}

const folderFields = (f: DriveFolder) => ({ folder_id: f.id, folder_name: f.name, folder_url: f.url, location: f.root });

/**
 * Finds the car's folder by plate and links it to the deal. One folder: linked. None or several: a person looks.
 * Run after an AR is created (the "docs" sync job) and by "Find the folder again".
 */
export async function linkFolder(plateDisplay: string, dealId: string | null, deps: DocsDeps = defaultDocsDeps()): Promise<"linked" | "none" | "several"> {
  const plate = normalizePlate(plateDisplay);
  const found = await deps.bridge.findFolder(plate);
  const row = { plate_no: plate, plate_display: plate, ...(dealId ? { deal_id: dealId } : {}) };
  if (found.length === 1) {
    const { error } = await deps.admin.from("unit_folders").upsert({ ...row, ...folderFields(found[0]), match_status: "linked", candidates: [] }, { onConflict: "plate_no" });
    if (error) throw new Error(`Could not save the folder link: ${error.message}`);
    await scanFolder(plate, deps);
    await readPending(plate, READ_AT_ONCE * 2, deps).catch(() => undefined); // start reading now; the scheduler finishes the rest
    return "linked";
  }
  const status = found.length === 0 ? "none" : "several";
  const { error } = await deps.admin.from("unit_folders").upsert({ ...row, folder_id: null, folder_name: null, folder_url: null, match_status: status, candidates: found.map((f) => ({ id: f.id, name: f.name, url: f.url, root: f.root })) as unknown as Json }, { onConflict: "plate_no" });
  if (error) throw new Error(`Could not save the folder link: ${error.message}`);
  return status;
}

// ---------------- adding documents by plate (the IN flow) ----------------

export interface CarFolder { plate: string; plateDisplay: string; folderName: string; folderUrl: string | null; location: Root; created: boolean; inInventory: boolean }
export type FolderPreview =
  | { state: "invalid"; message: string }
  | { state: "several"; message: string }
  | { state: "existing"; plate: string; plateDisplay: string; folderName: string; location: Root; files: number; inInventory: boolean }
  | { state: "new"; plate: string; plateDisplay: string; folderName: string; inInventory: boolean };

/** "SUZUKI SPRESSO" → "Suzuki Spresso"; short codes (E, MT, GLS) and anything with digits stay as written. */
const nice = (s: string) => s.trim().split(/\s+/).map((w) => (w.length > 3 && !/\d/.test(w) ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(" ");

/** The folder name the team uses: "21 Toyota Vios (ABC1234)". The year and the make and type come from the inventory when the plate is there. */
export function folderNameFor(plateDisplay: string, unit?: Pick<InventoryUnit, "makeType" | "year"> | null): string {
  const yy = fullYear(unit?.year).slice(-2);
  const make = (unit?.makeType ?? "").trim().replace(/^(19|20)\d{2}\s+/, "");
  const head = [/^\d{2}$/.test(yy) ? yy : "", make ? nice(make) : ""].filter(Boolean).join(" ");
  return `${head ? head + " " : ""}(${plateDisplay})`.slice(0, 100);
}

export const PLATE_INPUT = /^[A-Z0-9]{5,8}$/;
type UnitLookup = (plate: string) => Promise<Pick<InventoryUnit, "makeType" | "year"> | null>;
const noUnit: UnitLookup = async () => null;

/** What adding documents for this plate would do, without changing anything. */
export async function previewCarFolder(plateInput: string, deps: DocsDeps = defaultDocsDeps(), unitOf: UnitLookup = noUnit): Promise<FolderPreview> {
  const plate = normalizePlate(plateInput);
  if (!PLATE_INPUT.test(plate)) return { state: "invalid", message: "Type the whole plate number, like NKF4771." };
  const display = plateInput.trim().toUpperCase().replace(/\s+/g, "");
  const unit = await unitOf(plate).catch(() => null);
  const { data: row } = await deps.admin.from("unit_folders").select("*").eq("plate_no", plate).maybeSingle();
  if (row?.match_status === "linked" && row.folder_id) {
    const { count } = await deps.admin.from("folder_files").select("id", { count: "exact", head: true }).eq("plate_no", plate);
    return { state: "existing", plate, plateDisplay: row.plate_display, folderName: row.folder_name ?? row.plate_display, location: row.location as Root, files: count ?? 0, inInventory: !!unit };
  }
  const found = await deps.bridge.findFolder(plate);
  if (found.length > 1) return { state: "several", message: "More than one folder in Drive has this plate. Choose the right one in Car documents first." };
  if (found.length === 1) return { state: "existing", plate, plateDisplay: display, folderName: found[0].name, location: found[0].root, files: 0, inInventory: !!unit };
  return { state: "new", plate, plateDisplay: display, folderName: folderNameFor(display, unit), inInventory: !!unit };
}

/**
 * The car's folder for this plate: the one that exists (linked, and its files listed), or a new one in Available.
 * Staff only type the plate; the name is built from the inventory.
 */
export async function ensureCarFolder(plateInput: string, deps: DocsDeps = defaultDocsDeps(), unitOf: UnitLookup = noUnit): Promise<CarFolder> {
  const plate = normalizePlate(plateInput);
  if (!PLATE_INPUT.test(plate)) throw new Error("Type the whole plate number, like NKF4771.");
  const display = plateInput.trim().toUpperCase().replace(/\s+/g, "");
  const unit = await unitOf(plate).catch(() => null);
  const { data: row } = await deps.admin.from("unit_folders").select("*").eq("plate_no", plate).maybeSingle();
  if (row?.match_status === "linked" && row.folder_id) return { plate, plateDisplay: row.plate_display, folderName: row.folder_name ?? row.plate_display, folderUrl: row.folder_url, location: row.location as Root, created: false, inInventory: !!unit };
  const found = await deps.bridge.findFolder(plate);
  if (found.length > 1) throw new Error("More than one folder in Drive has this plate. Choose the right one in Car documents first.");
  const folder = found.length === 1 ? { ...found[0], created: false } : await deps.bridge.createFolder(folderNameFor(display, unit));
  const { error } = await deps.admin.from("unit_folders").upsert({ plate_no: plate, plate_display: (row?.plate_display ?? display), ...folderFields(folder), match_status: "linked", candidates: [] }, { onConflict: "plate_no" });
  if (error) throw new Error(`Could not save the folder link: ${error.message}`);
  if (!folder.created) await scanFolder(plate, deps).catch(() => undefined); // an existing folder: its files show up too
  return { plate, plateDisplay: row?.plate_display ?? display, folderName: folder.name, folderUrl: folder.url, location: folder.root, created: folder.created, inInventory: !!unit };
}

/** Uses one of the several candidate folders (Documentation decides which is right). */
export async function chooseFolder(plate: string, folderId: string, deps: DocsDeps = defaultDocsDeps()): Promise<void> {
  const key = normalizePlate(plate);
  const { data: row } = await deps.admin.from("unit_folders").select("candidates").eq("plate_no", key).single();
  const candidate = ((row?.candidates ?? []) as unknown as DriveFolder[]).find((c) => c.id === folderId);
  if (!candidate) throw new Error("That folder is not one of the matches.");
  await deps.admin.from("unit_folders").update({ ...folderFields(candidate), match_status: "linked", candidates: [] }).eq("plate_no", key);
  await scanFolder(key, deps);
}

/** Lists Available and Sold and makes sure every car folder has a row, linked to its deal when there is one. */
/** Cars whose folder is no longer in Drive (deleted or renamed away): their link is dropped so the page does not show a folder that is gone. */
export function vanishedLinks(linked: readonly string[], found: ReadonlySet<string>, driveListingWasEmpty: boolean): string[] {
  return driveListingWasEmpty ? [] : linked.filter((plate) => !found.has(plate)); // an empty answer from Drive is never taken as "everything was deleted"
}

export async function refreshFolders(deps: DocsDeps = defaultDocsDeps()): Promise<{ folders: number; skipped: number; duplicates: number }> {
  const lists = await Promise.all((["available", "sold"] as Root[]).map((r) => deps.bridge.listFolders(r)));
  const byPlate = new Map<string, DriveFolder[]>();
  let skipped = 0;
  for (const folder of lists.flat()) {
    const plate = plateOfFolderName(folder.name);
    if (!plate) { skipped++; continue; }
    byPlate.set(plate, [...(byPlate.get(plate) ?? []), folder]);
  }
  // a car an Admin removed from MAD stays out, even though its Drive folder is still there
  const register = deps.admin as unknown as { from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => Promise<{ data: { plate_no: string; archived_at: string | null }[] | null }> } } };
  const { data: rows } = await register.from("docs_units").select("plate_no, archived_at").in("plate_no", [...byPlate.keys()].slice(0, 2000));
  const alive = new Set((rows ?? []).filter((r) => !r.archived_at).map((r) => r.plate_no));
  for (const r of rows ?? []) if (r.archived_at && !alive.has(r.plate_no)) byPlate.delete(r.plate_no);
  const { data: units } = await deps.admin.from("deal_units").select("plate_no, deal_id").in("plate_no", [...byPlate.keys()].slice(0, 2000));
  const dealOf = new Map((units ?? []).map((u) => [u.plate_no, u.deal_id]));
  let duplicates = 0;
  for (const [plate, list] of byPlate) {
    const display = /\(([^()]+)\)\s*$/.exec(list[0].name)?.[1].trim().toUpperCase() ?? plate;
    const base = { plate_no: plate, plate_display: display, ...(dealOf.has(plate) ? { deal_id: dealOf.get(plate) } : {}) };
    if (list.length === 1) await deps.admin.from("unit_folders").upsert({ ...base, ...folderFields(list[0]), match_status: "linked", candidates: [] }, { onConflict: "plate_no" });
    else {
      duplicates++;
      await deps.admin.from("unit_folders").upsert({ ...base, folder_id: null, folder_name: null, folder_url: null, match_status: "several", candidates: list as unknown as Json }, { onConflict: "plate_no" });
    }
  }
  const { data: linkedRows } = await deps.admin.from("unit_folders").select("plate_no").eq("match_status", "linked");
  const gone = vanishedLinks((linkedRows ?? []).map((r) => r.plate_no), new Set(byPlate.keys()), lists.flat().length === 0);
  if (gone.length) await deps.admin.from("unit_folders").update({ match_status: "none", folder_id: null, folder_name: null, folder_url: null, candidates: [] }).in("plate_no", gone);
  return { folders: byPlate.size, skipped, duplicates };
}

// ---------------- files ----------------

/**
 * What a look at the Drive folder changes in the database: files that are in the folder and not yet known are added, and files that are known
 * but are no longer in the folder (deleted or moved by someone in Drive) are removed, so the page never shows photos that are gone.
 */
/**
 * Records files of a car folder. A file already recorded (the same Drive file) is skipped, so a photo that the folder check and the upload
 * both find is listed once. Needs migration 33; until it is applied the plain insert is used.
 */
async function insertFiles(admin: DocsDeps["admin"], rows: Record<string, unknown>[]) {
  const first = await admin.from("folder_files").upsert(rows as never, { onConflict: "plate_no,drive_file_id", ignoreDuplicates: true });
  if (first.error && /no unique or exclusion constraint/i.test(first.error.message)) return admin.from("folder_files").insert(rows as never);
  return first;
}

export function planFolderSync<T extends { id: string; drive_file_id: string }>(inDrive: readonly string[], known: readonly T[]): { fresh: string[]; gone: T[] } {
  const live = new Set(inDrive), have = new Set(known.map((k) => k.drive_file_id));
  return { fresh: inDrive.filter((id) => !have.has(id)), gone: known.filter((k) => !live.has(k.drive_file_id)) };
}

/** Reads the folder's file list into the database: new files wait to be read, files that left the folder are dropped. */
export async function scanFolder(plate: string, deps: DocsDeps = defaultDocsDeps()): Promise<{ added: number; removed: number }> {
  const key = normalizePlate(plate);
  const { data: folder } = await deps.admin.from("unit_folders").select("folder_id").eq("plate_no", key).single();
  if (!folder?.folder_id) throw new Error("This car has no folder linked yet.");
  const listing = await deps.bridge.listFiles(folder.folder_id);
  const { data: known } = await deps.admin.from("folder_files").select("id, drive_file_id").eq("plate_no", key);
  const plan = planFolderSync(listing.files.map((f) => f.id), known ?? []);
  const freshIds = new Set(plan.fresh);
  const fresh = listing.files.filter((f) => freshIds.has(f.id));
  if (plan.gone.length) {
    const { error } = await deps.admin.from("folder_files").delete().in("id", plan.gone.map((g) => g.id));
    if (error) throw new Error(`Could not remove the files that left the folder: ${error.message}`);
  }
  if (fresh.length) {
    const { error } = await insertFiles(deps.admin, fresh.map((f) => ({
      plate_no: key, drive_file_id: f.id, filename: f.name, mime_type: f.mimeType, size_bytes: f.size, drive_url: f.url, source: "drive",
      created_at: f.createdAt,
      // a file that is not a picture or a PDF cannot be read: it is just "other"
      ...(READABLE.test(f.mimeType) && !isReceiptFile(f.name) ? {} : { read_status: "done", doc_types: ["other"] }), // receipt copies put there by Documentation are not car documents: never scanned
    })));
    if (error) throw new Error(`Could not save the file list: ${error.message}`);
  }
  await deps.admin.from("unit_folders").update({ scanned_at: new Date().toISOString(), location: listing.root }).eq("plate_no", key);
  await recompute(key, deps);
  return { added: fresh.length, removed: plan.gone.length };
}

/** Re-works the types, flags and duplicates of a car's files, and the suggested case. */
export async function recompute(plate: string, deps: Pick<DocsDeps, "admin"> = { admin: createAdminClient() }): Promise<Car | null> {
  const car = await loadCar(plate, deps);
  if (!car) return null;
  for (const r of car.analysis.files) {
    const file = car.files.find((f) => f.id === r.id)!;
    const types = file.doc_types_source === "manual" ? file.doc_types : r.types;
    const same = JSON.stringify([types, r.flags, r.duplicateOf]) === JSON.stringify([file.doc_types, file.flags, file.duplicate_of]);
    if (!same) await deps.admin.from("folder_files").update({ doc_types: types, flags: r.flags, duplicate_of: r.duplicateOf }).eq("id", file.id);
  }
  if (car.folder.case_source === "auto" && car.files.some((f) => f.read_status === "done") && car.folder.case_type !== car.suggestedCase) {
    await deps.admin.from("unit_folders").update({ case_type: car.suggestedCase }).eq("plate_no", car.folder.plate_no);
  }
  await syncOrExpiry(deps.admin, car).catch(() => undefined); // the car's papers are not held up by it
  return loadCar(plate, deps);
}

/** The OR's "valid until" read on the car's official receipts becomes the car's OR expiry (Car documents, Car Inventory, the OR reminders). Rules: `nextOrExpiry`. */
async function syncOrExpiry(admin: Admin, car: Car): Promise<void> {
  const plate = car.folder.plate_no;
  const papers = [...car.files, ...car.archive.filter((f) => f.archive === "transfer")]; // the new OR back from the transfer counts too; payment papers do not
  const db = admin as unknown as SupabaseClient;
  const { data: unit } = await db.from("docs_units_current").select("id, or_expiry, year_model").eq("plate_no", plate).maybeSingle();
  if (!unit) return;
  const model = Number(fullYear(String(unit.year_model ?? "")));
  const found = orFromPapers(papers.filter((f) => f.read_status === "done").flatMap((f) => detectionsOf(f.details) ?? []), plate, manilaToday(), Number.isInteger(model) && model > 1900 ? model : null);
  if (!found) return;
  const fromPapers = found.date;
  const saved = (unit.or_expiry as string | null) ?? null;
  let byScanner = false;
  if (saved && fromPapers < saved.slice(0, 10)) { // only then does it matter who wrote the saved date
    const { data: last } = await db.from("docs_unit_history").select("source").eq("unit_id", unit.id).eq("field", "or_expiry").order("at", { ascending: false }).limit(1).maybeSingle();
    byScanner = OR_SOURCES.includes(String(last?.source ?? ""));
  }
  const next = nextOrExpiry(saved, fromPapers, byScanner);
  if (next) await db.from("docs_units").update({ or_expiry: next, last_change_source: found.how, updated_by: null }).eq("id", unit.id);
}

export interface ReadProgress { read: number; remaining: number; waitSeconds: number | null; error: string | null }

/** Reads up to `limit` waiting (or failed) photos of a car. Stops politely when the AI service asks to wait. */
export async function readPending(plate: string, limit = 2, deps: DocsDeps = defaultDocsDeps(), opts: { retryFailed?: boolean } = {}): Promise<ReadProgress> {
  const key = normalizePlate(plate);
  if (process.env.DOCS_READER?.trim().toLowerCase() === "grokbot" && deps.after) {
    // the grokbot reads a car's photos together, in the background: start it and report what is waiting
    if (opts.retryFailed) await deps.admin.from("folder_files").update({ read_status: "pending", read_error: null }).eq("plate_no", key).eq("read_status", "failed");
    const { scheduleScan } = await import("./bot-scan");
    scheduleScan(key, 0);
    const { count } = await deps.admin.from("folder_files").select("id", { count: "exact", head: true }).eq("plate_no", key).eq("read_status", "pending");
    return { read: 0, remaining: count ?? 0, waitSeconds: null, error: null };
  }
  const statuses = opts.retryFailed ? ["pending", "failed"] : ["pending"];
  const { data: todo } = await deps.admin.from("folder_files").select("*").eq("plate_no", key).in("read_status", statuses).order("created_at").order("filename").limit(limit);
  let read = 0, error: string | null = null, waitSeconds: number | null = null;
  // A few photos at a time: each is a separate request, so they are read side by side.
  await Promise.all((todo ?? []).map(async (file) => {
    try {
      const preview = await deps.bridge.preview(file.drive_file_id, PREVIEW_SIZE);
      const reading = await deps.read({ base64: preview.base64, mime: preview.mimeType }, file.filename, key);
      await saveReading(deps.admin, file, reading);
      read++;
    } catch (err) {
      error = docsErrorText(err);
      if (err instanceof GroqError) { if (/busy|too many/i.test(err.message)) waitSeconds = 30; return; } // a problem with the AI service, not with the photo: it stays waiting and is tried again later
      await deps.admin.from("folder_files").update({ read_status: "failed", read_error: error, read_at: new Date().toISOString() }).eq("id", file.id);
    }
  }));
  await recompute(key, deps);
  const { count } = await deps.admin.from("folder_files").select("id", { count: "exact", head: true }).eq("plate_no", key).eq("read_status", "pending");
  if (read > 0 && (count ?? 0) === 0) await deps.after?.(key).catch(() => undefined);
  return { read, remaining: count ?? 0, waitSeconds, error };
}

export async function saveReading(admin: Admin, file: Pick<FileRow, "id">, reading: Reading) {
  const status = reading.legible ? "done" : "unreadable";
  const best = reading.detections.length ? Math.min(...reading.detections.map((d) => d.confidence)) : null;
  // a person who turned the photo upright knows better than the bot: their turn stays through a new scan
  const { data: was } = await admin.from("folder_files").select("details").eq("id", file.id).maybeSingle();
  const turned = was?.details && typeof was.details === "object" && !Array.isArray(was.details) && (was.details as Record<string, Json>).turned === true;
  const { error } = await admin.from("folder_files").update({
    read_status: status, read_error: null, read_at: new Date().toISOString(), confidence: best,
    details: { detections: reading.detections, notes: reading.notes, ...(turned ? { rotation: rotationOf(was!.details), turned: true } : { rotation: reading.rotation }) } as unknown as Json,
  }).eq("id", file.id);
  if (error) throw new Error(`Could not save the reading: ${error.message}`);
}

/**
 * Reads waiting photos across every car, a few at a time, for the scheduler: new photos get read without anyone pressing a button.
 * Each photo is read once; nothing already read is sent again.
 */
export async function readSomePending(limit = 6, deps: DocsDeps = defaultDocsDeps()): Promise<{ read: number; remaining: number; capped?: boolean }> {
  // The free AI plan has a budget per day. The scheduler uses at most DOCS_DAILY_READS (default 60) photos a day and leaves the rest for people pressing "Read".
  if (process.env.DOCS_READER?.trim().toLowerCase() === "grokbot") return { read: 0, remaining: 0 }; // the grokbot scans when photos are added or when someone presses Scan, never on a timer
  const cap = Number(process.env.DOCS_DAILY_READS) || 60;
  const since = new Date(); since.setUTCHours(0, 0, 0, 0);
  const { count: today } = await deps.admin.from("folder_files").select("id", { count: "exact", head: true }).gte("read_at", since.toISOString());
  if ((today ?? 0) >= cap) return { read: 0, remaining: 0, capped: true };
  // With the stand-in reader on (development and the browser tests), only the test cars are touched, never real photos.
  let waiting = deps.admin.from("folder_files").select("plate_no").eq("read_status", "pending");
  if (process.env.DOCS_FAKE_READER === "1") waiting = waiting.like("plate_no", "ZZT%");
  const { data: todo } = await waiting.order("created_at").limit(limit);
  const plates = [...new Set((todo ?? []).map((t) => t.plate_no))];
  let read = 0;
  for (const plate of plates) read += (await readPending(plate, READ_AT_ONCE, deps)).read;
  const { count } = await deps.admin.from("folder_files").select("id", { count: "exact", head: true }).eq("read_status", "pending");
  return { read, remaining: count ?? 0 };
}

// ---------------- what people decide ----------------

const log = (admin: Admin, actor: string, action: string, entityId: string, after: Json) =>
  admin.from("audit_logs").insert({ actor_id: actor, action, entity: "unit_folder", entity_id: null, after: { plate: entityId, ...(after as object) } as Json });

/** A person says what a file is (or null: go back to the reading). */
export async function setFileTypes(fileId: string, types: DocType[] | null, actor: string, deps: DocsDeps = defaultDocsDeps()): Promise<void> {
  if (types && !types.every((t) => (DOC_TYPES as readonly string[]).includes(t))) throw new Error("That is not a document type.");
  const { data: file } = await deps.admin.from("folder_files").select("plate_no, filename, stage").eq("id", fileId).single();
  if (!file) throw new Error("File not found.");
  await deps.admin.from("folder_files").update(types ? { doc_types: types, doc_types_source: "manual" } : { doc_types_source: "auto" }).eq("id", fileId);
  await recompute(file.plate_no, deps);
  await log(deps.admin, actor, "docs.set_types", file.plate_no, { file: file.filename, types, area: file.stage });
}

const EDITABLE = ["documentNumber", "plate", "motorNo", "chassisNo", "ownerName", "holderName", "sellerName", "buyerName", "secretaryName", "representativeName", "idType", "validUntil", "lender"] as const;
export type ReadingPatch = Partial<Record<(typeof EDITABLE)[number], string>> & { copy?: "original" | "photocopy" | null; orKind?: "registration" | "last" | null; deedKind?: "open" | "closed" | null; notarized?: boolean | null; noDamage?: boolean };

/** A person corrects what the bot read on one document of a photo. Only known fields, trimmed and limited; the original reading is kept in `original`. */
export async function editReading(fileId: string, index: number, patch: ReadingPatch, actor: string, deps: DocsDeps = defaultDocsDeps()): Promise<void> {
  const { data: file } = await deps.admin.from("folder_files").select("plate_no, filename, details, stage").eq("id", fileId).single();
  if (!file) throw new Error("File not found.");
  const details = (file.details && typeof file.details === "object" && !Array.isArray(file.details) ? file.details : {}) as Record<string, unknown>;
  const dets = Array.isArray(details.detections) ? ([...details.detections] as Record<string, unknown>[]) : [];
  if (!dets[index]) throw new Error("That document is not on this photo.");
  const next = { ...dets[index] };
  for (const k of EDITABLE) if (k in patch) {
    const v = String(patch[k] ?? "").trim().slice(0, 120);
    if (k === "validUntil" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("The date must look like 2027-03-31.");
    next[k] = v || null;
  }
  if ("copy" in patch) next.copy = patch.copy === "original" || patch.copy === "photocopy" ? patch.copy : null;
  if ("orKind" in patch) next.orKind = patch.orKind === "registration" || patch.orKind === "last" ? patch.orKind : null;
  if ("deedKind" in patch) next.deedKind = patch.deedKind === "open" || patch.deedKind === "closed" ? patch.deedKind : null;
  if ("notarized" in patch) next.notarized = patch.notarized === true || patch.notarized === false ? patch.notarized : null;
  if (patch.noDamage) next.defects = null;
  dets[index] = next;
  const original = details.original ?? details.detections;
  await deps.admin.from("folder_files").update({ details: { ...details, detections: dets, original, edited: true, reviewed: [] } as unknown as Json }).eq("id", fileId);
  await recompute(file.plate_no, deps);
  await log(deps.admin, actor, "docs.edit_reading", file.plate_no, { file: file.filename, index, fields: Object.keys(patch), area: file.stage });
}

/** A person turns the photo upright when the bot guessed the turn wrong. Only how MAD shows it changes (Drive is never changed); a new scan keeps it. */
export async function turnFile(fileId: string, rotation: 0 | 90 | 180 | 270, actor: string, deps: DocsDeps = defaultDocsDeps()): Promise<void> {
  const { data: file } = await deps.admin.from("folder_files").select("plate_no, filename, details, stage").eq("id", fileId).single();
  if (!file) throw new Error("File not found.");
  const details = (file.details && typeof file.details === "object" && !Array.isArray(file.details) ? file.details : {}) as Record<string, unknown>;
  await deps.admin.from("folder_files").update({ details: { ...details, rotation, turned: true } as unknown as Json }).eq("id", fileId);
  await log(deps.admin, actor, "docs.turn_file", file.plate_no, { file: file.filename, rotation, area: file.stage });
}

/** "Checked, this is fine": the warning is not raised again for this file (until the photo is scanned again). */
export async function reviewFlag(fileId: string, flag: string, accept: boolean, actor: string, deps: DocsDeps = defaultDocsDeps()): Promise<void> {
  const { data: file } = await deps.admin.from("folder_files").select("plate_no, filename, details, flags, stage").eq("id", fileId).single();
  if (!file) throw new Error("File not found.");
  const details = (file.details && typeof file.details === "object" && !Array.isArray(file.details) ? file.details : {}) as Record<string, unknown>;
  const now = Array.isArray(details.reviewed) ? (details.reviewed as string[]) : [];
  if (accept && !(file.flags ?? []).includes(flag)) throw new Error("That warning is no longer on this file.");
  const reviewed = accept ? [...new Set([...now, flag.slice(0, 300)])] : now.filter((x) => x !== flag);
  await deps.admin.from("folder_files").update({ details: { ...details, reviewed } as unknown as Json }).eq("id", fileId);
  await recompute(file.plate_no, deps);
  await log(deps.admin, actor, accept ? "docs.accept_flag" : "docs.unaccept_flag", file.plate_no, { file: file.filename, area: file.stage });
}

/** Puts one photo back to "not read yet" so the next scan reads it again (a person's corrections on it are dropped). */
export async function resetFile(fileId: string, actor: string, deps: DocsDeps = defaultDocsDeps()): Promise<string> {
  const { data: file } = await deps.admin.from("folder_files").select("plate_no, filename, stage, details").eq("id", fileId).single();
  if (!file) throw new Error("File not found.");
  const turned = !!file.details && typeof file.details === "object" && !Array.isArray(file.details) && (file.details as Record<string, Json>).turned === true; // the photo stays the way a person turned it
  await deps.admin.from("folder_files").update({ read_status: "pending", read_error: null, details: turned ? { rotation: rotationOf(file.details), turned: true } : {}, confidence: null, doc_types_source: "auto" }).eq("id", fileId);
  await recompute(file.plate_no, deps);
  await log(deps.admin, actor, "docs.reset_file", file.plate_no, { file: file.filename, area: file.stage });
  return file.plate_no;
}

/** Takes a photo out of the car's folder: it goes to the Drive trash (30 days to restore it there) and leaves the checklist. */
/** `note`: more facts for the history (afterApproval: the stage was already approved). */
export async function removeFile(fileId: string, actor: string, deps: DocsDeps = defaultDocsDeps(), note: { afterApproval?: true } = {}): Promise<{ plate: string; name: string }> {
  const { data: file } = await deps.admin.from("folder_files").select("plate_no, filename, drive_file_id, stage").eq("id", fileId).single();
  if (!file) throw new Error("File not found.");
  await deps.bridge.trashFile(file.drive_file_id);
  const { error } = await deps.admin.from("folder_files").delete().eq("id", fileId);
  if (error) throw new Error(`The file is in the Drive trash, but could not be taken off the list: ${error.message}`);
  await recompute(file.plate_no, deps);
  await log(deps.admin, actor, "docs.remove_file", file.plate_no, { file: file.filename, driveFileId: file.drive_file_id, area: file.stage, ...note });
  return { plate: file.plate_no, name: file.filename };
}

export async function setCase(plate: string, caseType: CaseType | null, actor: string, deps: DocsDeps = defaultDocsDeps()): Promise<void> {
  const key = normalizePlate(plate);
  await deps.admin.from("unit_folders").update(caseType ? { case_type: caseType, case_source: "manual" } : { case_source: "auto" }).eq("plate_no", key);
  await recompute(key, deps);
  await log(deps.admin, actor, "docs.set_case", key, { case: caseType ?? "auto" });
}

export type MoveResult = { ok: true } | { ok: false; needsConfirm: true; missing: string[] } | { ok: false; error: string };

/** Moves the car's folder to Sold. Anything missing needs the person to confirm first. */
export async function moveToSold(plate: string, actor: string, confirmIncomplete: boolean, deps: DocsDeps = defaultDocsDeps()): Promise<MoveResult> {
  const key = normalizePlate(plate);
  const car = await loadCar(key, deps);
  if (!car?.folder.folder_id) return { ok: false, error: "This car has no folder linked." };
  if (car.folder.location === "sold") return { ok: false, error: "This car is already in Sold." };
  const missing = car.checklist.missing.map((m) => m.label);
  const flagged = car.analysis.files.filter(hasWarning).length;
  if ((missing.length || car.pending || flagged) && !confirmIncomplete) {
    return { ok: false, needsConfirm: true, missing: [...missing, ...(car.pending ? [`${car.pending} photo${car.pending === 1 ? "" : "s"} not read yet`] : []), ...(flagged ? [`${flagged} file${flagged === 1 ? "" : "s"} still to check`] : [])] };
  }
  const moved = await deps.bridge.move(car.folder.folder_id);
  await deps.admin.from("unit_folders").update({ ...folderFields(moved), moved_at: new Date().toISOString(), moved_by: actor }).eq("plate_no", key);
  await log(deps.admin, actor, "docs.move_to_sold", key, { complete: missing.length === 0, missing });
  return { ok: true };
}

/** The car's saved folder is gone (left over from an earlier Drive): the link should be dropped and the folder found or made again. */
export function staleFolderError(err: unknown): boolean {
  return /not inside|not found|not allowed|permission|access/i.test(err instanceof Error ? err.message : String(err));
}

// ---------------- Sales upload ----------------

export interface UploadResult { fileId: string; filename: string; driveFileId: string; types: DocType[]; flags: string[]; readStatus: string }

/** One photo from Sales: into the car's Drive folder, then read, and the checklist updates. */
export async function uploadPhoto(input: { plate: string; actor: string; bytes: Uint8Array; mime: string; label?: string; /** leave the photo waiting: the grokbot scans the car's photos together later */ deferRead?: boolean; /** IN: the papers the car came with; OUT: after the sale. Kept in the car's activity history. */ area?: "in" | "out" }, deps: DocsDeps = defaultDocsDeps()): Promise<UploadResult> {
  const key = normalizePlate(input.plate);
  const { data: folder } = await deps.admin.from("unit_folders").select("folder_id, match_status").eq("plate_no", key).maybeSingle();
  if (!folder?.folder_id || folder.match_status !== "linked") throw new Error("This car has no document folder linked yet. Ask Documentation to check it.");
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const pdf = input.mime === "application/pdf";
  const filename = `${stamp}_${input.label ?? "upload"}.${pdf ? "pdf" : "jpg"}`;
  const uploaded = await deps.bridge.upload(folder.folder_id, filename, input.bytes, input.mime);
  const record = { plate_no: key, drive_file_id: uploaded.id, filename, mime_type: input.mime, size_bytes: input.bytes.length, drive_url: uploaded.url, source: "upload", uploaded_by: input.actor, stage: input.area === "out" ? "out" : "in" };
  // the folder check may have listed this very file a moment ago: then that row is the one (marked as an upload), never a second one
  let saved = await deps.admin.from("folder_files").upsert(record, { onConflict: "plate_no,drive_file_id" }).select("*").single();
  if (saved.error && /no unique or exclusion constraint/i.test(saved.error.message)) saved = await deps.admin.from("folder_files").insert(record).select("*").single();
  const { data: row, error } = saved;
  if (error || !row) throw new Error(`Uploaded, but could not record the file: ${error?.message ?? "unknown"}`);
  // a PDF scan is read like the other photos, from Drive's picture of its first page (the background read): not here, from the file itself
  if (!input.deferRead && !pdf) try {
    const reading = await deps.read({ base64: Buffer.from(input.bytes).toString("base64"), mime: input.mime }, filename, key);
    await saveReading(deps.admin, row, reading);
  } catch (err) {
    await deps.admin.from("folder_files").update({ read_status: "failed", read_error: docsErrorText(err) }).eq("id", row.id);
  }
  const car = await recompute(key, deps);
  const after = car?.files.find((f) => f.id === row.id);
  await Promise.resolve(log(deps.admin, input.actor, "docs.upload", key, { file: filename, area: input.area ?? null, types: (after?.doc_types ?? []).filter((t) => t !== "other") })).catch(() => undefined);
  await deps.after?.(key).catch(() => undefined);
  return { fileId: row.id, filename, driveFileId: uploaded.id, types: (after?.doc_types ?? []) as DocType[], flags: after?.flags ?? [], readStatus: after?.read_status ?? "pending" };
}

export { detectionsOf, toInput };
export type { FolderRow };
