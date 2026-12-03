import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sameName } from "../names";
import { recompute, saleOfPlate } from "../service";
import type { Json } from "@/lib/supabase/database.types";
import { CAR_COLUMN, carRecordOf, carRecords, carValueOf, fillEmptyCarFields } from "./car-record";
import { checkOrcrValue, FIELDS_OF, kindOfFile, orcrLabel, REQUIRED, type OrcrField, type OrcrKind } from "./fields";

export { kindOfFile };

// A person checks the details OCR read on an OR or CR, against the paper, and confirms them (Docs/OCR_READER_DESIGN.md). Only then do they
// count: they become the paper's reading, fill the car's empty Car Inventory boxes, and are compared with the rest (analyze.ts).

type Admin = ReturnType<typeof createAdminClient>;
export interface ConfirmInput { values: Partial<Record<OrcrField, string>>; asPrinted: OrcrField[]; copy: "original" | "photocopy" }
export type ConfirmResult = { ok: true } | { ok: false; error?: string; fields?: Partial<Record<OrcrField, string>> };
/** `after`: the team is told the papers are read (the scan message, the register's paper boxes, "move to Sold"); `soldSheet`: the SOLD INFORMATION sheet hears the new OR/CR are back. */
export interface ConfirmDeps { admin: Admin; after?: (plate: string) => Promise<unknown>; soldSheet?: (plate: string, actor: string) => Promise<unknown> }
const defaultConfirmDeps = (): ConfirmDeps => ({
  admin: createAdminClient(),
  after: (plate) => import("../workflow").then((m) => m.afterReading(plate)),
  soldSheet: (plate, actor) => import("@/lib/soldinfo/auto").then((m) => m.autoSoldSheetQuietly(plate, "transfer", actor ? { id: actor, name: null } : null)),
});

interface FileForCheck { id: string; plate_no: string; filename: string; read_status: string; doc_types: string[]; doc_types_source: string; archive: string | null; archive_tag: string | null; details: Json }

const TYPE: Record<OrcrKind, "official_receipt" | "certificate_of_registration"> = { or: "official_receipt", cr: "certificate_of_registration" };
const obj = (v: Json): Record<string, Json> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Json>) : {});

/** The buyer of the car: the sale recorded for the plate, else the AR's buyer. */
async function buyerOf(admin: Admin, plate: string): Promise<string | null> {
  const sale = await saleOfPlate(admin, plate).catch(() => null);
  if (sale?.buyer) return sale.buyer;
  const { data: folder } = await admin.from("unit_folders").select("deal_id").eq("plate_no", plate).maybeSingle();
  if (!folder?.deal_id) return null;
  const { data: deal } = await admin.from("deals").select("buyer_name").eq("id", folder.deal_id).maybeSingle();
  return deal?.buyer_name ?? null;
}

export async function confirmOrcr(fileId: string, input: ConfirmInput, actor: string, deps: ConfirmDeps = defaultConfirmDeps()): Promise<ConfirmResult> {
  const { admin } = deps;
  const { data } = await admin.from("folder_files").select("id, plate_no, filename, read_status, doc_types, doc_types_source, archive, archive_tag, details").eq("id", fileId).maybeSingle();
  const file = data as FileForCheck | null;
  if (!file) return { ok: false, error: "That paper was not found." };
  if (file.read_status !== "to_check") return { ok: false, error: file.read_status === "done" ? "Someone already checked this paper." : "This paper is still being read." };
  const kind = kindOfFile(file);
  if (!kind) return { ok: false, error: "This paper is not an OR or CR." };

  // every value: in the form Gold Aces keeps it, or as printed when the person said so; the required boxes filled
  const values: Partial<Record<OrcrField, string>> = {};
  const fields: Partial<Record<OrcrField, string>> = {};
  for (const field of FIELDS_OF[kind]) {
    const raw = String(input.values[field] ?? "").trim();
    if (!raw) { if (REQUIRED[kind].includes(field)) fields[field] = "Fill this in from the paper."; continue; }
    const checked = checkOrcrValue(field, raw);
    if (checked.ok) values[field] = checked.value;
    else if (input.asPrinted.includes(field)) values[field] = raw.replace(/\s+/g, " ").toUpperCase().slice(0, 80);
    else fields[field] = `${checked.reason} If the paper really says this, tick "This is how it is printed".`;
  }
  if (Object.keys(fields).length) return { ok: false, fields };

  const details = obj(file.details);
  const ocrValues = obj(obj(details.ocr).values ?? {}) as Record<string, string>;
  const asPrinted = input.asPrinted.filter((f) => values[f] !== undefined);
  const detection = { type: TYPE[kind], confidence: 1, copy: input.copy, defects: [], ...values };
  const now = new Date().toISOString();
  // only a paper still waiting is confirmed: two people pressing Confirm at once write it once
  const { data: saved } = await admin.from("folder_files").update({
    read_status: "done", read_by: "person", checked_by: actor, checked_at: now, read_at: now, copy_chosen: input.copy,
    details: { ...details, detections: [detection], asPrinted } as unknown as Json,
  }).eq("id", fileId).eq("read_status", "to_check").select("id");
  if (!saved?.length) return { ok: false, error: "Someone already checked this paper." };

  const changed = (Object.keys({ ...ocrValues, ...values }) as OrcrField[]).filter((f) => (ocrValues[f] ?? "") !== (values[f] ?? "")).map((f) => ({ field: f, ocr: ocrValues[f] ?? null, confirmed: values[f] ?? null }));
  await Promise.resolve(admin.from("audit_logs").insert({ actor_id: actor, action: "docs.check_orcr", entity: "unit_folder", entity_id: null, after: { plate: file.plate_no, file: file.filename, kind, changed, asPrinted } as unknown as Json })).catch(() => undefined);

  if (file.archive === "transfer") {
    // the new owner's papers: the car record keeps the car's own details; the new owner should be the buyer
    const buyer = await buyerOf(admin, file.plate_no);
    const flags = values.ownerName && buyer && !sameName(values.ownerName, buyer) ? [`The new owner on the ${kind.toUpperCase()} is ${values.ownerName}, but the buyer is ${buyer}.`] : [];
    await admin.from("folder_files").update({ flags }).eq("id", fileId);
    // the new OR and CR are all checked: the SOLD INFORMATION sheet follows (it never sends the same photos twice)
    const { data: open } = await admin.from("folder_files").select("id, archive_tag").eq("plate_no", file.plate_no).eq("archive", "transfer").in("read_status", ["pending", "reading", "to_check"]);
    if (!(open ?? []).some((f) => f.archive_tag === "OR" || f.archive_tag === "CR")) await deps.soldSheet?.(file.plate_no, actor)?.catch(() => undefined);
    return { ok: true };
  }
  const fill = Object.fromEntries(Object.entries(values).filter(([f]) => !asPrinted.includes(f as OrcrField))) as Partial<Record<OrcrField, string>>;
  await fillEmptyCarFields(admin, file.plate_no, fill, actor);
  await recompute(file.plate_no, deps);
  await deps.after?.(file.plate_no)?.catch(() => undefined);
  return { ok: true };
}

/**
 * "Use the paper's value": one Car Inventory box takes the value a person confirmed on this OR/CR (Buying, Documentation). The value is read
 * here from the checked paper, never taken from the browser, and only when Car Inventory says something else.
 */
export async function applyPaperValue(fileId: string, field: OrcrField, actor: string, deps: { admin: Admin } = { admin: createAdminClient() }): Promise<string> {
  const { data } = await deps.admin.from("folder_files").select("plate_no, read_by, archive, archive_tag, doc_types, doc_types_source, details").eq("id", fileId).maybeSingle();
  const file = data as (Pick<FileForCheck, "plate_no" | "archive" | "archive_tag" | "doc_types" | "doc_types_source" | "details"> & { read_by: string | null }) | null;
  if (!file || file.read_by !== "person" || file.archive || !kindOfFile(file)) throw new Error("Only a checked OR or CR of the car's own papers can set Car Inventory.");
  const detection = obj(((obj(file.details).detections as Json[] | undefined) ?? [])[0] ?? null);
  const value = typeof detection[field] === "string" ? (detection[field] as string) : "";
  const column = CAR_COLUMN[field];
  const v = carValueOf(field, value);
  if (!column || v === null) throw new Error(`The ${orcrLabel("cr", field).toLowerCase()} on the paper does not fit Car Inventory's format: change it there by hand.`);
  const car = await carRecordOf(deps.admin, file.plate_no);
  if (!car) throw new Error("This car is not in Car Inventory.");
  if (String(car.values[column] ?? "").trim().toUpperCase() === v.toUpperCase()) throw new Error("Car Inventory already says the same.");
  const { error } = await carRecords(deps.admin).update({ [column]: v, updated_by: actor, last_change_source: "orcr" }).eq("id", car.id);
  if (error) throw new Error(`Could not save: ${error.message}`);
  await recompute(file.plate_no, deps);
  return file.plate_no;
}
