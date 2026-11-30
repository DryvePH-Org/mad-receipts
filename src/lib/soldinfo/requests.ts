import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SOLD_INFO_SHEET_ID } from "@/lib/dashboard/sheets";
import { sniffImage } from "@/lib/docs/bot-add";
import { enqueueJob, SOLD_SHEET_ACTION } from "@/lib/grokbot/client";
import { defaultGrokbotDeps } from "@/lib/grokbot/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRequest, DOCS, jobFields, readAnswer, type SoldSheetDetails, type SoldSheetDoc, type SoldSheetKind } from "./request-plan";

// A sold car's papers, sent from MAD to the sheet grokbot, which writes the SOLD INFORMATION sheet (Docs/SOLD_SHEET_GROKBOT.md).
// Three steps, like Add Documents: make the request (what the person typed), add each photo (one request each, so a big batch never hits a size
// limit), then send it. The photos are kept in the private sold-sheet bucket and given to the grokbot as links that work for 90 minutes.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
const BUCKET = "sold-sheet";
const LINK_SECONDS = 90 * 60;
export const MAX_FILES = 15;

export async function createSoldSheetRequest(input: Record<string, unknown>, actor: string): Promise<{ ok: true; id: string; plate: string } | { ok: false; errors: Record<string, string> }> {
  const checked = checkRequest(input);
  if (!checked.ok) return checked;
  const { data, error } = await db().from("sold_sheet_requests").insert({ plate_no: checked.plate, kind: checked.kind, details: checked.details, created_by: actor }).select("id").single();
  if (error || !data) return { ok: false, errors: { form: `Could not save: ${error?.message ?? "unknown"}` } };
  return { ok: true, id: data.id as string, plate: checked.plate };
}

/** One photo of a request that is not sent yet. The browser has already made it a JPEG (as on Add Documents); anything else is refused. */
export async function addSoldSheetPhoto(requestId: string, doc: string, bytes: Uint8Array, actor: string): Promise<{ ok: true; name: string } | { ok: false; error: string; status: number }> {
  if (!(DOCS as readonly string[]).includes(doc)) return { ok: false, error: "Say what the photo is.", status: 400 };
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, error: "That file is not a photo.", status: 415 };
  const client = db();
  const { data: req } = await client.from("sold_sheet_requests").select("id, plate_no, status").eq("id", requestId).maybeSingle();
  if (!req) return { ok: false, error: "That request was not found.", status: 404 };
  if (req.status !== "draft") return { ok: false, error: "This request was already sent. Start a new one.", status: 409 };
  const { count } = await client.from("sold_sheet_files").select("id", { count: "exact", head: true }).eq("request_id", requestId);
  if ((count ?? 0) >= MAX_FILES) return { ok: false, error: `At most ${MAX_FILES} photos in one request.`, status: 400 };
  const jpeg = kind === "jpeg" ? bytes : await (await import("@/lib/docs/photo-convert")).photoToJpeg(bytes, kind);
  const name = `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}_${doc}_${(count ?? 0) + 1}.jpg`;
  const path = `${req.plate_no}/${requestId}/${name}`;
  const up = await client.storage.from(BUCKET).upload(path, jpeg, { contentType: "image/jpeg", upsert: false });
  if (up.error) return { ok: false, error: `Could not keep the photo: ${up.error.message}`, status: 422 };
  const { error } = await client.from("sold_sheet_files").insert({ request_id: requestId, plate_no: req.plate_no, doc, storage_path: path, filename: name, size_bytes: jpeg.length, uploaded_by: actor });
  if (error) { await client.storage.from(BUCKET).remove([path]); return { ok: false, error: `Could not record the photo: ${error.message}`, status: 422 }; }
  return { ok: true, name };
}

/** Sends the request to the sheet grokbot (it waits in the queue until the bot's address is set on the server). */
export async function sendSoldSheetRequest(requestId: string, actorName: string | null): Promise<{ ok: true; jobId: string; waiting: boolean } | { ok: false; error: string }> {
  const client = db();
  const { data: req } = await client.from("sold_sheet_requests").select("id, plate_no, kind, details, status, created_by").eq("id", requestId).maybeSingle();
  if (!req) return { ok: false, error: "That request was not found." };
  if (req.status !== "draft") return { ok: false, error: "This request was already sent." };
  const { data: files } = await client.from("sold_sheet_files").select("id, doc, storage_path, filename").eq("request_id", requestId).order("created_at");
  if (!files?.length) return { ok: false, error: "Add at least one photo." };
  const linked = [];
  for (const f of files) {
    const { data: s, error } = await client.storage.from(BUCKET).createSignedUrl(f.storage_path as string, LINK_SECONDS);
    if (error || !s) return { ok: false, error: `Could not make a link for ${f.filename}: ${error?.message ?? "unknown"}` };
    linked.push({ file_id: f.id as string, name: f.filename as string, doc: f.doc as SoldSheetDoc, url: s.signedUrl });
  }
  const deps = defaultGrokbotDeps();
  if (!deps.config) return { ok: false, error: "The grokbot is not set up on this server." };
  const fields = jobFields({ plate: req.plate_no as string, kind: req.kind as SoldSheetKind, details: req.details as SoldSheetDetails, requestedBy: actorName }, linked);
  try {
    const { jobId } = await enqueueJob(SOLD_SHEET_ACTION, fields, deps, { sheetId: SOLD_INFO_SHEET_ID, plate: req.plate_no as string, createdBy: (req.created_by as string | null) ?? null });
    const waiting = !deps.config.lines?.sold_sheet;
    await client.from("sold_sheet_requests").update({ status: waiting ? "waiting" : "sent", job_id: jobId, sent_at: new Date().toISOString() }).eq("id", requestId);
    return { ok: true, jobId, waiting };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not send it to the grokbot." };
  }
}

/**
 * The grokbot answered (or the job failed without an answer): the request takes the summary, the flags and the error, and the sheet is
 * copied again so Sold information and the car's Sale and transfer tab show the new row. Called by the callback and by the queue.
 */
export async function applySoldSheetAnswer(jobId: string): Promise<void> {
  const client = db();
  const { data: job } = await client.from("grokbot_jobs").select("id, status, result, error").eq("id", jobId).maybeSingle();
  if (!job || (job.status !== "done" && job.status !== "failed")) return;
  const answer = readAnswer(job.result);
  await client.from("sold_sheet_requests").update({
    status: job.status === "done" ? "done" : "failed", summary: answer.summary, flags: answer.flags, result: job.result ?? null, error: job.status === "failed" ? ((job.error as string | null) ?? "The grokbot could not do it.") : null,
    answered_at: new Date().toISOString(),
  }).eq("job_id", jobId);
  if (job.status === "done") await (await import("./copy-server")).copySoldInfo().catch((e) => console.warn(`[soldinfo] copy after the grokbot's answer failed: ${e instanceof Error ? e.message : "unknown"}`));
}

export interface SoldSheetRequestView { id: string; plate: string; kind: SoldSheetKind; status: string; summary: string | null; flags: string[]; error: string | null; createdAt: string; answeredAt: string | null; by: string | null; files: number }

/** The latest requests (of one car, or of every car), newest first. */
export async function loadSoldSheetRequests(plate?: string, limit = 30): Promise<SoldSheetRequestView[]> {
  const client = db();
  let q = client.from("sold_sheet_requests").select("id, plate_no, kind, status, summary, flags, error, created_at, answered_at, created_by").neq("status", "draft").order("created_at", { ascending: false }).limit(limit);
  if (plate) q = q.eq("plate_no", plate);
  const { data, error } = await q;
  if (error || !data?.length) return [];
  const ids = data.map((r) => r.id as string), people = [...new Set(data.map((r) => r.created_by as string | null).filter((x): x is string => !!x))];
  const [{ data: files }, { data: names }] = await Promise.all([
    client.from("sold_sheet_files").select("request_id").in("request_id", ids),
    people.length ? client.from("profiles").select("id, full_name").in("id", people) : Promise.resolve({ data: [] as { id: string; full_name: string | null }[] }),
  ]);
  const count = new Map<string, number>(); for (const f of files ?? []) count.set(f.request_id as string, (count.get(f.request_id as string) ?? 0) + 1);
  const name = new Map((names ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? null]));
  return data.map((r) => ({ id: r.id as string, plate: r.plate_no as string, kind: r.kind as SoldSheetKind, status: r.status as string, summary: (r.summary as string | null) ?? null, flags: (r.flags as string[]) ?? [], error: (r.error as string | null) ?? null, createdAt: r.created_at as string, answeredAt: (r.answered_at as string | null) ?? null, by: r.created_by ? name.get(r.created_by as string) ?? null : null, files: count.get(r.id as string) ?? 0 }));
}
