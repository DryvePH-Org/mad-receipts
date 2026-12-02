"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { autoSoldSheetQuietly } from "@/lib/soldinfo/auto";
import { z } from "zod";
import { requireModule, requireModuleFor, requireAdmin, requireAnyModule } from "@/lib/auth";
import { approvesOut, editsPapers, editsTransfer, isAdmin, movesToSold, type Role } from "@/lib/roles";
import { deleteArchiveFile } from "@/lib/docs/archive";
import { removeFile, resetFile, editReading, reviewFlag, chooseFolder, defaultDocsDeps, docsErrorText, linkFolder, previewCarFolder, type FolderPreview, moveToSold, readPending, refreshFolders, scanFolder, setCase, setFileTypes, type MoveResult, type ReadProgress } from "@/lib/docs/service";
import { CASES, CHOOSABLE, type CaseType, type DocType } from "@/lib/docs/types";
import { runOcrQueue, tellUntyped } from "@/lib/docs/ocr/queue";
import { confirmOrcr, applyPaperValue } from "@/lib/docs/ocr/confirm";
import { CR_FIELDS, OR_FIELDS, type OrcrField } from "@/lib/docs/ocr/fields";
import { approveStage, loadStageApprovals, withdrawStage } from "@/lib/docs/stage-approval";
import { isTransferTag } from "@/lib/docs/transfer-papers";
import { outCheck, transferCheck } from "@/lib/docs/stage-checks";
import { allowed } from "@/lib/docs/stage";
import { stageFor } from "@/lib/docs/stage-server";
import { fileCarReceipts, fileDealReceipts } from "@/lib/docs/receipts-drive";
import { carAdded } from "@/lib/notify/events";
import { unitForFolder } from "@/lib/docsbible/unit-lookup";
import { removeUnit } from "@/lib/docsbible/remove-unit-server";
import { addUnit, unitStatus, type AddUnitResult, type UnitStatus } from "@/lib/docsbible/add-unit-server";
import { markRegisterSold, recordHandoff, setRegisterClassification, syncRegister } from "@/lib/docsbible/sync";
import { releaseTransfer, deliverTransfer } from "@/lib/transfers/steps-server";
import { handoffOf, isSoldCar } from "@/lib/transfers/handoff";
import type { Rule } from "@/lib/docs/stage";
import { adminFix, afterReading, approveUnit, handoffUnit, returnUnit, saveDetails, setHandoffChecked, type StepResult } from "@/lib/docs/workflow";
import { normalizePlate } from "@/lib/rules/plate";
import { manilaToday } from "@/lib/dates";
import { createAdminClient } from "@/lib/supabase/admin";

export type Done = { ok: true; message: string } | { ok: false; message: string };
const plateSchema = z.string().min(5).max(20);

/** The rules for this car right now. The server enforces them, so pressing a button out of order never works, whatever the page showed. */
async function rulesFor(plate: string) {
  const stage = await stageFor(plate);
  if (!stage) throw new Error("This car is not in Car documents.");
  return stage.rules;
}

/** The rules of the handoff steps: from the car's documents stage when it has a folder, otherwise from the handoff itself (a sold car with no folder goes through the transfer too). */
async function handoffRules(plate: string): Promise<{ handoff: Rule; markReturned: Rule }> {
  const stage = await stageFor(plate);
  if (stage) return stage.rules;
  const h = await handoffOf(plate), out = !!h?.handedOffAt && !h.backAt;
  return {
    handoff: !(await isSoldCar(plate)) ? { allowed: false, reason: "Mark the car as Sold first.", adminOverride: false } : out ? { allowed: false, reason: "Already handed off.", adminOverride: false } : { allowed: true, reason: null },
    markReturned: out ? { allowed: true, reason: null } : { allowed: false, reason: h?.backAt ? "The papers are already back." : "The papers have not been handed off.", adminOverride: false },
  };
}

async function guard<T>(fn: () => Promise<T>, fail: (message: string) => T): Promise<T> {
  try { return await fn(); } catch (err) {
    if (typeof err === "object" && err && "digest" in err) throw err; // redirects and 403s from requireRole
    return fail(docsErrorText(err));
  }
}

/** Reads the Available and Sold folders so every car has a row. */
export async function refreshFoldersAction(): Promise<Done> {
  await requireModule("documents");
  return guard<Done>(async () => {
    const r = await refreshFolders();
    revalidatePath("/documents");
    return { ok: true as const, message: `${r.folders} car folders found${r.duplicates ? `, ${r.duplicates} plate${r.duplicates === 1 ? "" : "s"} with more than one folder` : ""}${r.skipped ? `, ${r.skipped} folder${r.skipped === 1 ? "" : "s"} without a plate in the name skipped` : ""}.` };
  }, (message) => ({ ok: false as const, message }));
}

/** Looks at the folder's files again (new photos added in Drive show up and wait to be read). */
export async function rescanAction(plate: string): Promise<Done> {
  await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const { added, removed } = await scanFolder(p.data);
    revalidatePath(`/documents/${normalizePlate(p.data)}`);
    const said = [added ? `${added} new file${added === 1 ? "" : "s"} found` : "", removed ? `${removed} file${removed === 1 ? "" : "s"} no longer in the folder, removed from the list` : ""].filter(Boolean).join("; ");
    return { ok: true as const, message: said ? `${said}.` : "The folder has not changed." };
  }, (message) => ({ ok: false as const, message }));
}

/**
 * A quiet look at the car's Drive folder, asked by the car page every minute or so while it is open (no message): new photos put straight into
 * the folder are listed and sent to the scanner, and photos taken out of the folder disappear from the page. Returns whether anything changed.
 */
export async function syncFolderAction(plate: string): Promise<{ changed: boolean }> {
  await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { changed: false };
  try {
    // every open page of this car asks once a minute: one look at the Drive folder every 2 minutes is enough, whoever is watching
    const { data: last } = await createAdminClient().from("unit_folders").select("scanned_at").eq("plate_no", normalizePlate(p.data)).maybeSingle();
    if (last?.scanned_at && Date.now() - new Date(last.scanned_at as string).getTime() < 120_000) return { changed: false };
    const { added, removed } = await scanFolder(p.data);
    if (added > 0) after(() => tellUntyped(createAdminClient(), normalizePlate(p.data), undefined, manilaToday())); // new photos in Drive wait for someone to say what they are
    if (added || removed) revalidatePath(`/documents/${normalizePlate(p.data)}`);
    return { changed: added + removed > 0 };
  } catch { return { changed: false }; }
}

/** Reads the next couple of photos. The page calls this again until nothing is waiting. */
export async function readNextAction(plate: string, retryFailed = false): Promise<ReadProgress> {
  await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { read: 0, remaining: 0, waitSeconds: null, error: "Bad plate." };
  return guard<ReadProgress>(async () => {
    const rule = (await rulesFor(p.data)).scan;
    if (!rule.allowed) return { read: 0, remaining: 0, waitSeconds: null, error: rule.reason };
    const r = await readPending(p.data, { retryFailed });
    if (r.remaining) after(() => runOcrQueue());
    revalidatePath(`/documents/${normalizePlate(p.data)}`);
    return r;
  }, (error) => ({ read: 0, remaining: 0, waitSeconds: null, error }));
}

/** Who may work on a file depends on its stage: the IN papers need the Car documents module, the OUT papers the OUT module (Sales, Online Marketing, Documentation), the papers back from the transfer the transfer module. */
async function requireFileModule(fileId: string) {
  const { data } = z.uuid().safeParse(fileId).success ? await createAdminClient().from("folder_files").select("stage").eq("id", fileId).maybeSingle() : { data: null };
  const stage = data?.stage ?? "in";
  return requireModule(stage === "out" ? "upload" : stage === "transfer" ? "transfer" : "documents");
}

/** A photo of approved papers (IN, OUT or the papers back from the transfer) is changed only by an Admin; the page locks it too. A late paper can still be added. */
async function approvedLock(fileId: string, role: Role): Promise<string | null> {
  if (isAdmin(role) || !z.uuid().safeParse(fileId).success) return null;
  const { data } = await createAdminClient().from("folder_files").select("plate_no, stage").eq("id", fileId).maybeSingle();
  if (!data) return null;
  if (data.stage === "out" || data.stage === "transfer") return (await loadStageApprovals(data.plate_no))[data.stage as "out" | "transfer"] ? "This stage is approved. Ask an Admin to take the approval back first." : null;
  return (await inApproved(data.plate_no)) ? "The IN documents are approved. Ask an Admin to take the approval back first." : null;
}
const inApproved = async (plate: string) => !!(await createAdminClient().from("unit_workflow").select("docs_approved_at").eq("plate_no", normalizePlate(plate)).maybeSingle()).data?.docs_approved_at;

export async function setFileTypesAction(fileId: string, types: string[] | null): Promise<Done> {
  const user = await requireFileModule(fileId);
  { const lock = await approvedLock(fileId, user.role); if (lock) return { ok: false, message: lock }; }
  const id = z.uuid().safeParse(fileId);
  if (!id.success) return { ok: false, message: "Bad file." };
  const chosen = types ? types.filter((t): t is DocType => (CHOOSABLE as string[]).includes(t)) : null;
  if (types && chosen && chosen.length === 0) return { ok: false, message: "Choose at least one type." };
  return guard<Done>(async () => {
    await setFileTypes(id.data, chosen, user.id);
    after(() => runOcrQueue()); // an OR or CR just picked is read now
    const { data: f } = await createAdminClient().from("folder_files").select("plate_no").eq("id", id.data).maybeSingle();
    if (f) after(() => afterReading(f.plate_no).catch(() => undefined)); // a paper named: the team is told when the car's papers are all in
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: chosen ? "Saved." : "Back to what was read." };
  }, (message) => ({ ok: false as const, message }));
}

const patchSchema = z.object({
  documentNumber: z.string().max(120).optional(), plate: z.string().max(120).optional(), motorNo: z.string().max(120).optional(), chassisNo: z.string().max(120).optional(),
  ownerName: z.string().max(120).optional(), holderName: z.string().max(120).optional(), sellerName: z.string().max(120).optional(), buyerName: z.string().max(120).optional(),
  secretaryName: z.string().max(120).optional(), representativeName: z.string().max(120).optional(), idType: z.string().max(120).optional(), validUntil: z.string().max(10).optional(), lender: z.string().max(120).optional(),
  copy: z.enum(["original", "photocopy"]).nullable().optional(), orKind: z.enum(["registration", "last"]).nullable().optional(), deedKind: z.enum(["open", "closed"]).nullable().optional(), notarized: z.boolean().nullable().optional(), noDamage: z.boolean().optional(),
}).strict();

/** The staff correct what the bot read on one document of a photo. */
export async function editReadingAction(fileId: string, index: number, patch: unknown): Promise<Done> {
  const user = await requireFileModule(fileId);
  { const lock = await approvedLock(fileId, user.role); if (lock) return { ok: false, message: lock }; }
  const id = z.uuid().safeParse(fileId), p = patchSchema.safeParse(patch);
  if (!id.success || !p.success || !Number.isInteger(index) || index < 0 || index > 9) return { ok: false, message: "Bad request." };
  return guard<Done>(async () => {
    await editReading(id.data, index, p.data, user.id);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: "Saved. The warnings were checked again." };
  }, (message) => ({ ok: false as const, message }));
}

/** Read one photo again from scratch. */
export async function rescanFileAction(fileId: string): Promise<Done> {
  const user = await requireFileModule(fileId);
  { const lock = await approvedLock(fileId, user.role); if (lock) return { ok: false, message: lock }; }
  const id = z.uuid().safeParse(fileId);
  if (!id.success) return { ok: false, message: "Bad file." };
  return guard<Done>(async () => {
    const plate = await resetFile(id.data, user.id);
    after(() => runOcrQueue());
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: `This photo is read again in a moment (${plate}); you are then asked to check it.` };
  }, (message) => ({ ok: false as const, message }));
}

/** Remove a photo from the car's folder (Drive trash, restorable for 30 days). Documentation and Admin work in this module; the server asks for the module again. */
export async function removeFileAction(fileId: string): Promise<Done> {
  const user = await requireFileModule(fileId);
  { const lock = await approvedLock(fileId, user.role); if (lock) return { ok: false, message: lock }; }
  const id = z.uuid().safeParse(fileId);
  if (!id.success) return { ok: false, message: "Bad file." };
  return guard<Done>(async () => {
    const r = await removeFile(id.data, user.id);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: `${r.name} was removed. It is in the Drive trash for 30 days.` };
  }, (message) => ({ ok: false as const, message }));
}

/** "Checked, this is fine" on a warning (or take it back). */
export async function reviewFlagAction(fileId: string, flag: string, accept: boolean): Promise<Done> {
  const user = await requireFileModule(fileId);
  { const lock = await approvedLock(fileId, user.role); if (lock) return { ok: false, message: lock }; }
  const id = z.uuid().safeParse(fileId);
  if (!id.success || typeof flag !== "string" || !flag || flag.length > 300) return { ok: false, message: "Bad request." };
  return guard<Done>(async () => {
    await reviewFlag(id.data, flag, !!accept, user.id);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: accept ? "Marked as checked." : "The warning is back." };
  }, (message) => ({ ok: false as const, message }));
}

const ORCR_FIELDS = [...new Set([...CR_FIELDS, ...OR_FIELDS])] as [OrcrField, ...OrcrField[]];
const confirmSchema = z.object({
  values: z.partialRecord(z.enum(ORCR_FIELDS), z.string().max(120)),
  asPrinted: z.array(z.enum(ORCR_FIELDS)).max(ORCR_FIELDS.length),
  copy: z.enum(["original", "photocopy"]),
});

/** A person checked the details read from an OR or CR against the paper and confirms them (Buying, Documentation; the transfer's: Documentation). */
export async function confirmOrcrAction(fileId: string, input: unknown): Promise<Done & { fields?: Partial<Record<OrcrField, string>> }> {
  const user = await requireFileModule(fileId);
  const id = z.uuid().safeParse(fileId);
  const body = confirmSchema.safeParse(input);
  if (!id.success || !body.success) return { ok: false, message: "Bad request." };
  const { data: file } = await createAdminClient().from("folder_files").select("plate_no, stage").eq("id", id.data).maybeSingle();
  if (!file) return { ok: false, message: "That paper was not found." };
  if (!(file.stage === "transfer" ? editsTransfer(user.role) : editsPapers(user.role))) return { ok: false, message: "Buying and Documentation check the OR and CR." };
  return guard<Done & { fields?: Partial<Record<OrcrField, string>> }>(async () => {
    const r = await confirmOrcr(id.data, body.data, user.id);
    if (!r.ok) return { ok: false as const, message: r.error ?? "Some boxes need a look.", fields: r.fields };
    revalidatePath(`/documents/${file.plate_no}`);
    revalidatePath("/cars");
    return { ok: true as const, message: "Checked. Thank you." };
  }, (message) => ({ ok: false as const, message }));
}

/** "Use the paper's value": Car Inventory takes the confirmed OR/CR value for one box (Buying, Documentation). */
export async function applyPaperValueAction(plate: string, field: string, value: string): Promise<Done> {
  const user = await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  const f = z.enum(ORCR_FIELDS).safeParse(field);
  if (!p.success || !f.success || typeof value !== "string" || value.length > 120) return { ok: false, message: "Bad request." };
  if (!editsPapers(user.role)) return { ok: false, message: "Buying and Documentation settle the differences." };
  return guard<Done>(async () => {
    await applyPaperValue(normalizePlate(p.data), f.data, value, user.id);
    revalidatePath(`/documents/${normalizePlate(p.data)}`);
    revalidatePath("/cars");
    return { ok: true as const, message: "Car Inventory now has the paper's value." };
  }, (message) => ({ ok: false as const, message }));
}

export async function setCaseAction(plate: string, value: string): Promise<Done> {
  const user = await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  const caseType = value === "auto" ? null : (CASES as readonly string[]).includes(value) ? (value as CaseType) : undefined;
  if (caseType === undefined) return { ok: false, message: "Unknown case." };
  if (!isAdmin(user.role) && (await inApproved(p.data))) return { ok: false, message: "The IN documents are approved. Ask an Admin to take the approval back first." };
  return guard<Done>(async () => {
    await setCase(p.data, caseType, user.id);
    if (caseType) await setRegisterClassification(p.data, caseType, user.id).catch(() => undefined);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: "Saved." };
  }, (message) => ({ ok: false as const, message }));
}

/** Searches Drive for this plate's folder again. */
export async function relinkAction(plate: string): Promise<Done> {
  await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const key = normalizePlate(p.data);
    const { data: row } = await createAdminClient().from("unit_folders").select("plate_display, deal_id").eq("plate_no", key).maybeSingle();
    const result = await linkFolder(row?.plate_display ?? p.data, row?.deal_id ?? null);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: result === "linked" ? "Folder found and linked." : result === "none" ? "No folder with this plate yet." : "More than one folder matches. Choose the right one." };
  }, (message) => ({ ok: false as const, message }));
}

export async function chooseFolderAction(plate: string, folderId: string): Promise<Done> {
  await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success || !folderId) return { ok: false, message: "Bad request." };
  return guard<Done>(async () => {
    await chooseFolder(p.data, folderId);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: "Folder linked." };
  }, (message) => ({ ok: false as const, message }));
}

export async function moveToSoldAction(plate: string, confirmIncomplete: boolean): Promise<MoveResult> {
  const user = await requireModuleFor("upload", movesToSold);
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, error: "Bad plate." };
  return guard<MoveResult>(async () => {
    const rule = (await rulesFor(p.data)).moveToSold;
    if (!allowed(rule, isAdmin(user.role))) return { ok: false as const, error: rule.reason ?? "This car cannot be moved yet." };
    // an Admin going past a rule must say so: the confirmation lists what is open (the page asks for it)
    if (!rule.allowed && !confirmIncomplete) return { ok: false as const, needsConfirm: true as const, missing: [rule.reason ?? "Not ready"] };
    const r = await moveToSold(p.data, user.id, confirmIncomplete);
    if (r.ok) { await markRegisterSold(p.data, user.id).catch(() => undefined); revalidatePath("/documents", "layout"); }
    return r;
  }, (error) => ({ ok: false as const, error }));
}

// ---------------- details, approval and handoff ----------------

export type StepOutcome = { ok: true; message: string } | { ok: false; needsConfirm: true; missing: string[] } | { ok: false; message: string };
const outcome = (r: StepResult, message: string): StepOutcome => (r.ok ? { ok: true, message: r.notified === false ? `${message} Telegram could not be reached: tell marketing yourself.` : message } : "needsConfirm" in r ? r : { ok: false, message: r.error });

export async function saveDetailsAction(plate: string, data: unknown): Promise<Done> {
  const user = await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    await saveDetails(p.data, data, user.id);
    revalidatePath(`/documents/${normalizePlate(p.data)}`);
    return { ok: true as const, message: "Details saved." };
  }, (message) => ({ ok: false as const, message }));
}

export async function approveUnitAction(plate: string, confirmIncomplete: boolean): Promise<StepOutcome> {
  const user = await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<StepOutcome>(async () => {
    const rule = (await rulesFor(p.data)).approve;
    if (!rule.allowed) return { ok: false as const, message: rule.reason ?? "This cannot be approved yet." };
    const r = await approveUnit(p.data, user.id, confirmIncomplete);
    if (!r.ok) return outcome(r, "");
    const reg = await syncRegister(p.data, user.id).catch((e) => ({ ok: false as const, message: e instanceof Error ? e.message : "unknown" }));
    revalidatePath("/documents", "layout");
    return outcome(r, reg.ok ? "Approved. The car record is updated and marketing was told on Telegram." : `Approved and marketing was told, but the car record was not updated: ${reg.message} Press “Update the car record” on the car.`);
  }, (message) => ({ ok: false as const, message }));
}

export async function setHandoffCheckedAction(plate: string, keys: string[]): Promise<Done> {
  const user = await requireModule("transfer");
  const p = plateSchema.safeParse(plate);
  if (!p.success || !Array.isArray(keys)) return { ok: false, message: "Bad request." };
  return guard<Done>(async () => {
    await setHandoffChecked(p.data, keys, user.id);
    revalidatePath(`/documents/${normalizePlate(p.data)}`);
    return { ok: true as const, message: "Saved." };
  }, (message) => ({ ok: false as const, message }));
}

export async function handoffAction(plate: string, note: string, confirmIncomplete: boolean, checked?: string[]): Promise<StepOutcome> {
  const user = await requireModule("transfer");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<StepOutcome>(async () => {
    const rule = (await handoffRules(p.data)).handoff;
    if (!rule.allowed) return { ok: false as const, message: rule.reason ?? "This cannot be handed off yet." };
    const r = await handoffUnit(p.data, String(note ?? ""), user.id, confirmIncomplete, undefined, Array.isArray(checked) ? checked.map(String) : undefined);
    if (r.ok) { revalidatePath("/documents", "layout"); after(() => recordHandoff(p.data, "submitted", user.id).catch((e) => console.warn(`[docs] handoff record failed: ${e instanceof Error ? e.message : "unknown"}`))); }
    return outcome(r, "Handed off. You will be reminded every 3 days until it is marked as done.");
  }, (message) => ({ ok: false as const, message }));
}

export async function returnUnitAction(plate: string): Promise<Done> {
  const user = await requireModule("transfer");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const rule = (await handoffRules(p.data)).markReturned;
    if (!rule.allowed) return { ok: false as const, message: rule.reason ?? "This cannot be marked as done." };
    const r = await returnUnit(p.data, user.id);
    if (!r.ok) return { ok: false as const, message: "error" in r ? r.error : "Could not do that." };
    revalidatePath("/documents", "layout");
    after(() => recordHandoff(p.data, "received", user.id).catch((e) => console.warn(`[docs] handoff record failed: ${e instanceof Error ? e.message : "unknown"}`)));
    return { ok: true as const, message: "Marked as done. No more reminders for this car." };
  }, (message) => ({ ok: false as const, message }));
}

// ---------------- adding documents by plate ----------------

/** What adding documents for this plate would do: an existing folder, or a new one named from the inventory. */
export async function previewAddAction(plate: string): Promise<FolderPreview> {
  await requireModule("documents");
  const p = z.string().min(1).max(20).safeParse(plate);
  if (!p.success) return { state: "invalid", message: "Type the plate number." };
  try { return await previewCarFolder(p.data, defaultDocsDeps(), unitForFolder); }
  catch (err) { return { state: "invalid", message: docsErrorText(err) }; }
}

/** Is this plate already in MAD? (Asked when the plate is checked on the Add a car page.) */
export async function unitStatusAction(plate: string): Promise<UnitStatus> {
  await requireModule("documents");
  const p = z.string().min(1).max(20).safeParse(plate);
  return p.success ? unitStatus(p.data) : { exists: false };
}

const detailsSchema = z.object({
  make: z.string().max(120), model_variant: z.string().max(160), year_model: z.string().max(10), color: z.string().max(120),
  body_type: z.string().max(60).optional(), trans: z.string().max(10).optional(), fuel: z.string().max(40).optional(), mileage: z.string().max(40).optional(), category: z.string().max(60).optional(),
  reg_owner_name: z.string().max(160).optional(), buying_source: z.string().max(40).optional(), spare_key: z.string().max(40).optional(), cs_no: z.string().max(40).optional(),
  mo_file: z.string().max(120).optional(), awarded_to: z.string().max(120).optional(), encumbrance: z.string().max(120).optional(), arrival_date: z.string().max(20).optional(),
}).strict();

/** The car's details are saved: a new car of the Docs Bible. Documentation and Admin. */
export async function addUnitAction(plate: string, details: unknown, secondArrival: boolean): Promise<AddUnitResult> {
  const user = await requireModule("documents");
  const p = z.string().min(1).max(20).safeParse(plate), d = detailsSchema.safeParse(details);
  if (!p.success || !d.success) return { ok: false, message: "Some details are too long or missing." };
  const r = await addUnit(p.data, d.data, user.id, !!secondArrival);
  if (r.ok) { revalidatePath("/documents", "layout"); after(() => carAdded(r.plate, [d.data.year_model, d.data.make, d.data.model_variant].filter(Boolean).join(" "), user.id)); }
  return r;
}

/** The batch is in: the staff get one message that the scan is finished. */
export async function finishAddAction(plate: string): Promise<Done> {
  await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const key = normalizePlate(p.data);
    await createAdminClient().from("unit_workflow").update({ scan_notified_at: null }).eq("plate_no", key); // a new batch is announced again
    await afterReading(key).catch(() => undefined);
    revalidatePath(`/documents/${key}`);
    revalidatePath("/documents");
    return { ok: true as const, message: "Done." };
  }, (message) => ({ ok: false as const, message }));
}

// ---------------- receipts in the car's folder ----------------

/** Puts the car's saved receipts (and their proofs) into its Drive folder. Sales and Documentation: it is never done by itself. */
export async function fileReceiptsAction(plate: string): Promise<Done> {
  await requireAnyModule("documents", "new");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const r = await fileCarReceipts(p.data);
    await scanFolder(p.data).catch(() => undefined);
    revalidatePath(`/documents/${normalizePlate(p.data)}`);
    return { ok: true as const, message: r.filed ? `${r.filed} receipt${r.filed === 1 ? "" : "s"} put in the car's folder.` : "Every receipt is already in the folder." };
  }, (message) => ({ ok: false as const, message }));
}

/** The same button on the deal page: right after the receipt is saved, the unsigned copy can go into the car's folder. Sales and Documentation. */
export async function fileDealReceiptsAction(dealId: string): Promise<Done> {
  await requireAnyModule("documents", "new");
  if (!/^[0-9a-f-]{36}$/i.test(dealId)) return { ok: false, message: "That deal was not found." };
  return guard<Done>(async () => {
    const r = await fileDealReceipts(dealId);
    for (const plate of r.plates) await scanFolder(plate).catch(() => undefined);
    for (const plate of r.plates) revalidatePath(`/documents/${normalizePlate(plate)}`);
    revalidatePath(`/deals/${dealId}`);
    return { ok: true as const, message: r.filed ? `${r.filed} receipt${r.filed === 1 ? "" : "s"} saved in the car's folder as UNSIGNED copies.` : "Every receipt is already in the folder." };
  }, (message) => ({ ok: false as const, message }));
}

// ---------------- the Docs Bible register ----------------

/** Fills the car's row in MAD from its scan and checklist, now. Documentation and Admin. Needs the case chosen by a person. */
export async function updateRegisterAction(plate: string): Promise<Done> {
  const user = await requireModule("documents");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const r = await syncRegister(p.data, user.id);
    revalidatePath("/documents", "layout");
    return r.ok ? { ok: true as const, message: r.changed.length ? `The car record was updated (${r.changed.length} ${r.changed.length === 1 ? "column" : "columns"}).` : "The car record already matches this car's papers." } : { ok: false as const, message: r.message };
  }, (message) => ({ ok: false as const, message }));
}

/** Admin only: take a car out of MAD (entered by mistake). Archived, not destroyed; refused while the car has an AR. */
export async function removeUnitAction(plate: string): Promise<Done> {
  const user = await requireAdmin();
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<Done>(async () => {
    const r = await removeUnit(p.data, user.id);
    if (r.ok) { revalidatePath("/documents", "layout"); revalidatePath("/cars"); }
    return r;
  }, (message) => ({ ok: false as const, message }));
}

const fixSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approval") }), z.object({ kind: z.literal("handoff-reopen") }), z.object({ kind: z.literal("handoff-undo") }), z.object({ kind: z.literal("step-back") }),
  z.object({ kind: z.literal("handoff-edit"), note: z.string().max(300), checked: z.array(z.string().max(60)).max(40) }),
]);

/** Admin only: change a step that was already taken (withdraw the approval, edit or take back the handoff). The page asks first; every change is logged. */
export async function adminFixAction(plate: string, fix: unknown): Promise<Done> {
  const user = await requireAdmin();
  const p = plateSchema.safeParse(plate), f = fixSchema.safeParse(fix);
  if (!p.success || !f.success) return { ok: false, message: "Bad request." };
  return guard<Done>(async () => {
    const r = await adminFix(p.data, f.data, user.id);
    if (!r.ok) return { ok: false as const, message: "error" in r ? r.error : "Could not do that." };
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: { approval: "The approval was withdrawn. Approve again when the documents are right.", "handoff-edit": "The handoff was updated.", "step-back": "The transfer went back one step.", "handoff-reopen": "Marked as not back yet. The reminders start again.", "handoff-undo": "The handoff was taken back." }[f.data.kind] };
  }, (message) => ({ ok: false as const, message }));
}

const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");

/** The originals are given to the buyer or to the financing company. Documentation and Admin. */
export async function releaseTransferAction(plate: string, to: string, on: string): Promise<Done> {
  const user = await requireModule("transfer");
  const p = plateSchema.safeParse(plate), d = dayText.safeParse(on), who = z.string().max(70).safeParse(to);
  if (!p.success || !d.success || !who.success) return { ok: false, message: d.success ? "Bad request." : "Choose a date." };
  return guard<Done>(async () => {
    await releaseTransfer(p.data, who.data, d.data, user.id);
    revalidatePath("/documents", "layout");
    after(() => autoSoldSheetQuietly(p.data, "release", { id: user.id, name: user.fullName }, { on: d.data, to: who.data })); // the SOLD INFORMATION sheet: released, the row turns green
    return { ok: true as const, message: "Marked as released." };
  }, (message) => ({ ok: false as const, message }));
}

/** The buyer or the bank confirmed they have the originals: the transfer is finished. */
export async function deliverTransferAction(plate: string, on: string): Promise<Done> {
  const user = await requireModule("transfer");
  const p = plateSchema.safeParse(plate), d = dayText.safeParse(on);
  if (!p.success || !d.success) return { ok: false, message: "Choose a date." };
  return guard<Done>(async () => {
    await deliverTransfer(p.data, d.data, user.id);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: "Marked as delivered. The transfer is finished." };
  }, (message) => ({ ok: false as const, message }));
}

// ---------------- payment papers ----------------

/** An Admin removes a payment paper from the archive. */
export async function deleteArchiveFileAction(fileId: string): Promise<Done> {
  const user = await requireAdmin();
  const id = z.uuid().safeParse(fileId);
  if (!id.success) return { ok: false, message: "Bad request." };
  return guard<Done>(async () => {
    const r = await deleteArchiveFile(id.data, user.id);
    if (!r.ok) return r;
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: "Removed. It stays in the Drive trash for 30 days." };
  }, (message) => ({ ok: false as const, message }));
}

// ---------------- approving the OUT documents and the papers back from the transfer ----------------

/** The OUT documents are reviewed and approved by Sales (and the Admins). With `moveToSold`, the car's folder moves to Sold at the same time (Sales and Documentation). */
export async function approveOutAction(plate: string, confirmIncomplete: boolean, moveToSoldToo: boolean): Promise<StepOutcome> {
  const user = await requireModuleFor("upload", approvesOut);
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<StepOutcome>(async () => {
    const check = await outCheck(p.data);
    if (!check.rule.allowed && !(isAdmin(user.role) && confirmIncomplete && check.rule.adminOverride)) {
      return check.rule.adminOverride && isAdmin(user.role) ? { ok: false as const, needsConfirm: true as const, missing: [check.rule.reason ?? "Not ready"] } : { ok: false as const, message: check.rule.reason ?? "This cannot be approved yet." };
    }
    const r = await approveStage(p.data, "out", { id: user.id, name: user.fullName ?? "Someone" });
    if (!r.ok) return { ok: false as const, message: r.error };
    after(() => autoSoldSheetQuietly(p.data, "new_sale", { id: user.id, name: user.fullName })); // the SOLD INFORMATION sheet: the grokbot adds the car's row
    let message = "The OUT documents are approved.";
    const soldRule = moveToSoldToo ? (await rulesFor(p.data)).moveToSold : null;
    if (soldRule && !soldRule.allowed && !isAdmin(user.role)) message = `Approved. The car is not moved to Sold yet: ${soldRule.reason ?? "it is not ready"}`;
    else if (moveToSoldToo) {
      const m = await moveToSold(p.data, user.id, true);
      message = m.ok ? "Approved, and the car is moved to Sold." : `Approved. The car could not be moved to Sold yet: ${"error" in m ? m.error : "something is missing"}`;
      if (m.ok) await markRegisterSold(p.data, user.id).catch(() => undefined);
    }
    revalidatePath("/documents", "layout");
    return { ok: true as const, message };
  }, (message) => ({ ok: false as const, message }));
}

/** The papers that came back from the transfer are reviewed and approved by Documentation (and the Admins). */
export async function approveTransferAction(plate: string, confirmIncomplete: boolean): Promise<StepOutcome> {
  const user = await requireModule("transfer");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  return guard<StepOutcome>(async () => {
    const check = await transferCheck(p.data);
    if (!check.rule.allowed && !(isAdmin(user.role) && confirmIncomplete && check.rule.adminOverride)) {
      return check.rule.adminOverride && isAdmin(user.role) ? { ok: false as const, needsConfirm: true as const, missing: [check.rule.reason ?? "Not ready"] } : { ok: false as const, message: check.rule.reason ?? "This cannot be approved yet." };
    }
    const r = await approveStage(p.data, "transfer", { id: user.id, name: user.fullName ?? "Someone" });
    if (!r.ok) return { ok: false as const, message: r.error };
    // the papers are back and checked: the transfer moves to "Back at MAD" by itself (and "Handed off" first, when it was never recorded: Documentation may be setting an older car in place)
    const before = await handoffOf(p.data).catch(() => null);
    if (before && !before.handedOffAt) await handoffUnit(p.data, "Recorded when the papers back from the transfer were approved.", user.id, true).catch(() => undefined);
    await returnUnit(p.data, user.id).catch(() => undefined);
    revalidatePath("/documents", "layout");
    return { ok: true as const, message: "The papers are approved and back at MAD. The car is ready to be released to the buyer." };
  }, (message) => ({ ok: false as const, message }));
}

/** An Admin takes the approval of OUT or of the transfer back. */
export async function withdrawStageAction(plate: string, stage: "out" | "transfer"): Promise<Done> {
  const user = await requireAdmin();
  const p = plateSchema.safeParse(plate);
  if (!p.success || (stage !== "out" && stage !== "transfer")) return { ok: false, message: "Bad request." };
  const r = await withdrawStage(p.data, stage, user.id);
  if (!r.ok) return { ok: false, message: r.error };
  revalidatePath("/documents", "layout");
  return { ok: true, message: "The approval was taken back." };
}

/** Reads again the new OR and CR of the transfer that could not be read (OUT papers are never read). */
export async function scanStageAction(plate: string, stage: "out" | "transfer"): Promise<{ ok: boolean; message: string }> {
  if (stage === "out") await requireModule("upload"); else await requireModule("transfer");
  const p = plateSchema.safeParse(plate);
  if (!p.success) return { ok: false, message: "Bad plate." };
  const key = normalizePlate(p.data);
  // only a new OR or CR is read (by OCR, then checked by a person): the ones that failed go back in the queue
  await createAdminClient().from("folder_files").update({ read_status: "pending", read_error: null }).eq("plate_no", key).eq("stage", stage).eq("read_status", "failed").in("archive_tag", ["OR", "CR"]);
  revalidatePath(`/documents/${key}`);
  after(() => runOcrQueue());
  return { ok: true, message: "The OR and CR waiting are read in a moment; you are then asked to check them." };
}


/** A person says what a photo of the OUT documents is (or which of the four papers back from the transfer it is). Sales, Online Marketing and Documentation for OUT; Documentation for the transfer. */
export async function setStageFileTypeAction(fileId: string, stage: "out" | "transfer", value: string): Promise<Done> {
  const user = stage === "out" ? await requireModule("upload") : await requireModule("transfer");
  if (!z.string().uuid().safeParse(fileId).success) return { ok: false, message: "That file was not found." };
  const admin = createAdminClient();
  const { data: file } = await admin.from("folder_files").select("id, plate_no, stage, archive").eq("id", fileId).maybeSingle();
  if (!file || file.stage !== stage) return { ok: false, message: "That file was not found." };
  if (!isAdmin(user.role) && (await loadStageApprovals(file.plate_no))[stage]) return { ok: false, message: "This stage is approved. Ask an Admin to take the approval back first." };
  return guard<Done>(async () => {
    if (stage === "out") {
      if (!(["buyer_id", "deed_to_buyer", "acknowledgement_receipt", "other"] as string[]).includes(value)) return { ok: false as const, message: "Choose one of the papers." };
      await setFileTypes(fileId, [value as DocType], user.id);
    } else {
      if (!isTransferTag(value)) return { ok: false as const, message: "Choose one of the papers." };
      // a paper now said to be the new OR or CR is read (unless someone already checked it); anything else is filed as it is
      const { data: cur } = await admin.from("folder_files").select("archive_tag, read_status, read_by").eq("id", fileId).maybeSingle();
      const read = (value === "OR" || value === "CR") && cur?.archive_tag !== value && cur?.read_by !== "person";
      await admin.from("folder_files").update({ archive_tag: value, ...(read ? { read_status: "pending", read_by: null, details: {} } : cur?.read_status === "pending" ? { read_status: "done" } : {}) }).eq("id", fileId);
      if (read) after(() => runOcrQueue());
    }
    revalidatePath(`/documents/${file.plate_no}`);
    return { ok: true as const, message: "Saved." };
  }, (message) => ({ ok: false as const, message }));
}

/** Removes a photo of the OUT documents or of the transfer papers (a wrong photo). Once the stage is approved only an Admin can. */
export async function removeStageFileAction(fileId: string, stage: "out" | "transfer"): Promise<Done> {
  const user = stage === "out" ? await requireModule("upload") : await requireModule("transfer");
  if (!z.string().uuid().safeParse(fileId).success) return { ok: false, message: "That file was not found." };
  const admin = createAdminClient();
  const { data: file } = await admin.from("folder_files").select("id, plate_no, stage").eq("id", fileId).maybeSingle();
  if (!file || file.stage !== stage) return { ok: false, message: "That file was not found." };
  if (!isAdmin(user.role) && (await loadStageApprovals(file.plate_no))[stage]) return { ok: false, message: "This stage is approved. Ask an Admin to take the approval back first." };
  return guard<Done>(async () => {
    if (stage === "transfer") { const r = await deleteArchiveFile(fileId, user.id); if (!r.ok) return { ok: false as const, message: r.message }; }
    else await removeFile(fileId, user.id);
    revalidatePath(`/documents/${file.plate_no}`);
    return { ok: true as const, message: "Removed." };
  }, (message) => ({ ok: false as const, message }));
}
