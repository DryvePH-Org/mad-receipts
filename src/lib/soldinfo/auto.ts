import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SOLD_INFO_SHEET_ID } from "@/lib/dashboard/sheets";
import { signFileToken } from "@/lib/docs/signed-url";
import { enqueueJob, SOLD_SHEET_ACTION } from "@/lib/grokbot/client";
import { defaultGrokbotDeps } from "@/lib/grokbot/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { dateSoldForSheet } from "@/lib/sales/sold-follow-server";
import { jobFields, type JobFile, type SoldSheetDetails, type SoldSheetDoc, type SoldSheetKind } from "./request-plan";

// The SOLD INFORMATION sheet follows what staff already do in MAD, with nothing to type (Docs/SOLD_SHEET_GROKBOT.md):
//   Sales approve the OUT documents  -> a new sale: the car's OR and CR (IN documents), the buyer's ID and the deed (OUT), the sale from the passbook
//   the transfer scanner reads the new OR/CR (Sale and transfer)  -> the transferred CR is back, or the OR/CR are on hand
//   Documentation marks the originals released  -> released to the client
// MAD sends the sheet grokbot one job; the grokbot writes the sheet as before. The photos stay in the car's Drive folder: the grokbot gets the same
// short-lived links the scanners use. The same photos (or the same release) are never sent twice.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
const LINK_MINUTES = 90;

type Trigger = "new_sale" | "transfer" | "release";
interface FileRow { id: string; filename: string; stage: string; doc_types: string[] | null; archive: string | null; archive_tag: string | null; read_status: string; created_at: string }

/** Which paper a photo is, for the grokbot. Null: not one it needs. */
function docOf(f: FileRow, trigger: Trigger): SoldSheetDoc | null {
  const t = f.doc_types ?? [];
  if (trigger === "transfer") return f.archive === "transfer" ? (f.archive_tag === "OR" ? "or" : f.archive_tag === "CR" ? "cr" : null) : null;
  if (f.stage === "in" && !f.archive) return t.includes("certificate_of_registration") ? "cr" : t.includes("official_receipt") ? "or" : null;
  if (f.stage === "out" && !f.archive) return t.includes("buyer_id") ? "buyer_id" : t.includes("deed_to_buyer") || t.includes("deed_closed") ? "deed" : t.includes("secretary_certificate") ? "secretary_certificate" : null;
  return null;
}

/** The photos to send: the newest of each paper (a car photographed twice sends its latest). */
export function pickFiles(rows: FileRow[], trigger: Trigger): { doc: SoldSheetDoc; row: FileRow }[] {
  const out = new Map<SoldSheetDoc, FileRow>();
  for (const r of [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    if (r.read_status !== "done") continue;
    const doc = docOf(r, trigger);
    if (doc && !out.has(doc)) out.set(doc, r);
  }
  return [...out].map(([doc, row]) => ({ doc, row }));
}

/** The event the transfer papers stand for: the OR and CR together are "docs on hand"; the CR alone is "the transferred CR is back". */
export const transferKind = (docs: SoldSheetDoc[]): SoldSheetKind | null => (docs.includes("cr") && docs.includes("or") ? "transferred_orcr" : docs.includes("cr") ? "transferred_cr" : docs.includes("or") ? "transferred_orcr" : null);

/** How long a new sale waits for its details from the passbook (agent, date, price) before its row is sent without them. */
export const WAIT_FOR_SALE_DAYS = 3;
const WAITING = "waiting for the sale details from the passbook";

export async function autoSoldSheet(plate: string, trigger: Trigger, actor: { id: string; name: string | null } | null, release?: { on: string; to: string }, opts: { sendWithoutSale?: boolean } = {}): Promise<{ sent: boolean; reason?: string; jobId?: string }> {
  const client = db();
  const deps = defaultGrokbotDeps();
  if (!deps.config) return { sent: false, reason: "the grokbot is not set up on this server" };
  const secret = process.env.GROKBOT_CALLBACK_SECRET ?? "";

  // the photos
  let picked: { doc: SoldSheetDoc; row: FileRow }[] = [];
  if (trigger !== "release") {
    const { data } = await client.from("folder_files").select("id, filename, stage, doc_types, archive, archive_tag, read_status, created_at").eq("plate_no", plate).limit(500);
    picked = pickFiles((data ?? []) as FileRow[], trigger);
    if (!picked.length) return { sent: false, reason: "no papers to send yet" };
  }
  const kind: SoldSheetKind | null = trigger === "new_sale" ? "new_sale" : trigger === "release" ? "release" : transferKind(picked.map((p) => p.doc));
  if (!kind) return { sent: false, reason: "no OR or CR among the transfer papers" };
  const fileIds = picked.map((p) => p.row.id).sort();

  // never the same thing twice: the same photos for the same event, or the same release
  const { data: before } = await client.from("sold_sheet_requests").select("details, status").eq("plate_no", plate).eq("kind", kind).neq("status", "failed");
  const same = (before ?? []).some((r) => {
    const d = (r.details ?? {}) as SoldSheetDetails;
    return kind === "release" ? d.released_on === (release?.on ?? null) : JSON.stringify([...(d.file_ids ?? [])].sort()) === JSON.stringify(fileIds);
  });
  if (same) return { sent: false, reason: "already sent" };

  // what the grokbot used to be told in the chat, from MAD's own records: the sale (from the passbook) and the car
  const [{ data: sale }, { data: car }] = await Promise.all([
    client.from("car_sales").select("sold_on, agreed_price, sales, address, buyer").eq("plate_no", plate).eq("is_reference", false).order("sold_on", { ascending: false, nullsFirst: false }).limit(1).maybeSingle(),
    client.from("docs_units_current").select("trans").eq("plate_no", plate).maybeSingle(),
  ]);
  // a new sale's row is written once, so it waits for the passbook's sale (the 5-minute run sends it when it arrives, or after WAIT_FOR_SALE_DAYS without it)
  if (kind === "new_sale" && !opts.sendWithoutSale && !(sale?.sales && sale?.sold_on && sale?.agreed_price !== null && sale?.agreed_price !== undefined)) return { sent: false, reason: WAITING };
  // the sheet's DATE SOLD is the day the car was released to the buyer (the Sold tabs), not the reservation MAD keeps as the sale date (NDZ7659)
  const dateSold = sale ? await dateSoldForSheet(plate, (sale.buyer as string | null) ?? null, (sale.sold_on as string | null) ?? null) : null;
  const details: SoldSheetDetails = {
    sales_agent: (sale?.sales as string | null)?.trim().toUpperCase() || null, date_sold: dateSold, transmission: (car?.trans as string | null)?.toUpperCase() || null,
    agreed_price: sale?.agreed_price === null || sale?.agreed_price === undefined ? null : Number(sale.agreed_price), buyer_address: (sale?.address as string | null)?.trim() || null,
    row: null, between: null, replace: false, note: null, released_on: release?.on ?? null, released_to: release?.to ?? null, file_ids: fileIds,
  };
  const now = Date.now();
  const files: JobFile[] = picked.map((p) => ({ file_id: p.row.id, name: p.row.filename, doc: p.doc, url: `${deps.config!.callbackBase}/api/docs/scan-file/${signFileToken(p.row.id, secret, now, LINK_MINUTES)}` }));

  const { data: req, error } = await client.from("sold_sheet_requests").insert({ plate_no: plate, kind, details, status: "draft", created_by: actor?.id ?? null }).select("id").single();
  if (error || !req) return { sent: false, reason: `could not save the request: ${error?.message ?? "unknown"}` };
  try {
    const { jobId } = await enqueueJob(SOLD_SHEET_ACTION, jobFields({ plate, kind, details, requestedBy: actor?.name ?? null }, files), deps, { sheetId: SOLD_INFO_SHEET_ID, plate, createdBy: actor?.id ?? null });
    await client.from("sold_sheet_requests").update({ status: deps.config.lines?.sold_sheet ? "sent" : "waiting", job_id: jobId, sent_at: new Date().toISOString() }).eq("id", req.id as string);
    return { sent: true, jobId };
  } catch (e) {
    const reason = e instanceof Error ? e.message : "could not queue the job";
    await client.from("sold_sheet_requests").update({ status: "failed", error: reason }).eq("id", req.id as string);
    return { sent: false, reason };
  }
}

/**
 * Run every 5 minutes: the cars whose OUT documents were approved in the last two weeks and whose new-sale row was never sent. Each is sent once the passbook
 * has its sale, or after WAIT_FOR_SALE_DAYS without it (the row then has blanks for the staff to fill in).
 */
export async function sendWaitingSoldRows(now = new Date()): Promise<{ checked: number; sent: number }> {
  const client = db();
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const { data: approved } = await client.from("unit_stage_approvals").select("plate_no, approved_at").eq("stage", "out").gte("approved_at", since).limit(500);
  if (!approved?.length) return { checked: 0, sent: 0 };
  const { data: asked } = await client.from("sold_sheet_requests").select("plate_no").eq("kind", "new_sale").neq("status", "failed").in("plate_no", approved.map((a) => a.plate_no as string));
  const done = new Set((asked ?? []).map((r) => r.plate_no as string));
  let sent = 0;
  for (const a of approved.filter((x) => !done.has(x.plate_no as string)).slice(0, 10)) {
    const late = now.getTime() - Date.parse(String(a.approved_at)) > WAIT_FOR_SALE_DAYS * 86_400_000;
    const r = await autoSoldSheet(String(a.plate_no), "new_sale", null, undefined, { sendWithoutSale: late }).catch(() => ({ sent: false }));
    if (r.sent) sent++;
  }
  return { checked: approved.length - done.size, sent };
}

/** Never let the sheet stop the work that triggered it: a failure is logged, not thrown. */
export const autoSoldSheetQuietly = (...args: Parameters<typeof autoSoldSheet>) =>
  autoSoldSheet(...args).then((r) => { if (!r.sent && r.reason !== "already sent" && r.reason !== WAITING) console.info(`[soldinfo] ${args[1]} for ${args[0]} not sent: ${r.reason}`); }, (e) => console.warn(`[soldinfo] ${args[1]} for ${args[0]} failed: ${e instanceof Error ? e.message : "unknown"}`));
