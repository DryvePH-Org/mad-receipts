import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { appUrl, tell } from "@/lib/notify";
import { normalizePlate } from "@/lib/rules/plate";
import { createAdminClient } from "@/lib/supabase/admin";
import { lookalikeOf, type Car } from "./car";

// DocsBot's "scan finished" notice. DocsBot uploads a car's IN photos (POST /api/bot/docs/add); the scanner reads them in batches of 6, so an upload
// can be several scan jobs. When the CAR is finished (no IN photo waiting, no docs_scan job queued or sent), MAD posts one JSON notice to DocsBot
// (DOCSBOT_NOTIFY_URL, Bearer DOCSBOT_NOTIFY_SECRET) and DocsBot tells the Buying New Arrivals group to review. Per car, not per job.
// Never throws: a notice must never break a scan. The address and the secret are never stored or logged (only the HTTP status is).

export const MAX_ATTEMPTS = 6;
const TIMEOUT_MS = 10_000;
const LIST_MAX = 15;

export interface DocsBotNotice {
  event: "docs_scan_finished"; version: 1;
  plate: string; car_name: string; unit_url: string; stage: "in";
  photos_total: number; photos_read: number; photos_failed: number;
  files_to_check: number; lookalikes: number;
  papers_missing: string[]; papers_found: string[];
  scan_job_ids: string[]; finished_at: string;
}

/** The notice for a car whose scan is finished: counts and paper names only (no photo links, no owner names, no ID or document numbers). Pure. */
export function buildDocsBotNotice(car: Pick<Car, "folder" | "files" | "analysis" | "checklist">, jobIds: string[], now: Date): DocsBotNotice {
  const plate = normalizePlate(car.folder.plate_no);
  const inFiles = car.files.filter((f) => (f.stage ?? "in") === "in");
  const inIds = new Set(inFiles.map((f) => f.id));
  const available = car.checklist.items.filter((i) => i.stage === "available");
  return {
    event: "docs_scan_finished", version: 1,
    plate, car_name: (car.folder.folder_name ?? "").trim() || plate, unit_url: appUrl(`/documents/${plate}`), stage: "in",
    photos_total: inFiles.length,
    photos_read: inFiles.filter((f) => f.read_status === "done").length,
    photos_failed: inFiles.filter((f) => f.read_status === "failed").length,
    files_to_check: car.analysis.files.filter((r) => inIds.has(r.id) && r.flags.length > 0).length,
    lookalikes: inFiles.filter((f) => !!lookalikeOf(f.details)).length,
    papers_missing: available.filter((i) => !i.present && !i.optional).map((i) => i.label).slice(0, LIST_MAX),
    papers_found: available.filter((i) => i.present).map((i) => i.label).slice(0, LIST_MAX),
    scan_job_ids: jobIds.slice(0, 50),
    finished_at: now.toISOString(),
  };
}

export type NoticeOutcome = "off" | "not_due" | "busy" | "sent" | "failed";

export interface NoticeDeps {
  admin: SupabaseClient;
  env: { url: string; secret: string };
  fetch: typeof fetch;
  now: () => Date;
  loadCar: (plate: string) => Promise<Car | null>;
  /** a docs_scan job of this car is queued or sent, or a scan is about to start */
  isScanning: (plate: string) => Promise<boolean>;
  /** told once when the notice is given up */
  alert: (text: string) => Promise<void>;
}

export function defaultNoticeDeps(): NoticeDeps {
  const admin = createAdminClient() as unknown as SupabaseClient;
  return {
    admin,
    env: { url: (process.env.DOCSBOT_NOTIFY_URL ?? "").trim(), secret: (process.env.DOCSBOT_NOTIFY_SECRET ?? "").trim() },
    fetch: (...a) => fetch(...a),
    now: () => new Date(),
    loadCar: async (plate) => (await import("./service")).loadCar(plate, { admin: admin as never }),
    isScanning: async (plate) => (await import("./bot-scan")).isScanning(plate, admin as never),
    alert: (text) => tell({ category: "system_alert", dedupe: `alert:docsbot-notice:${new Date().toISOString().slice(0, 13)}`, text }),
  };
}

/** Sends the car's notice when it is due and the car's scan is finished. Safe to call from anywhere, any number of times: it sends once. */
export async function maybeNotifyDocsBot(plateIn: string, deps: NoticeDeps = defaultNoticeDeps()): Promise<NoticeOutcome> {
  const plate = normalizePlate(plateIn);
  if (!deps.env.url || !deps.env.secret) return "off";
  try {
    const { data: wf } = await deps.admin.from("unit_workflow").select("docsbot_notice_due_at, docsbot_notice_attempts").eq("plate_no", plate).maybeSingle();
    const due = (wf?.docsbot_notice_due_at as string | null | undefined) ?? null;
    if (!due) return "not_due";
    if (await deps.isScanning(plate)) return "busy";
    const car = await deps.loadCar(plate);
    if (!car) {
      await deps.admin.from("unit_workflow").update({ docsbot_notice_due_at: null, docsbot_notice_error: "The car has no document folder." }).eq("plate_no", plate);
      return "failed";
    }
    if (car.pending > 0) return "busy";
    // claim it: only the caller that moves the attempt count from what it read sends; another caller at the same moment finds nothing to claim
    const attempts = Number(wf?.docsbot_notice_attempts ?? 0);
    const { data: claimed } = await deps.admin.from("unit_workflow").update({ docsbot_notice_attempts: attempts + 1 }).eq("plate_no", plate).eq("docsbot_notice_attempts", attempts).not("docsbot_notice_due_at", "is", null).select("plate_no");
    if (!claimed?.length) return "busy";
    const { data: jobs } = await deps.admin.from("grokbot_jobs").select("id").eq("action", "docs_scan").eq("plate_no", plate).gte("created_at", due).order("created_at");
    const notice = buildDocsBotNotice(car, (jobs ?? []).map((j) => String(j.id)), deps.now());
    let problem: string | null = null;
    try {
      const res = await deps.fetch(deps.env.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.env.secret}` }, body: JSON.stringify(notice), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) problem = `DocsBot answered HTTP ${res.status}.`;
    } catch (e) {
      problem = e instanceof Error && /timeout|abort/i.test(e.name + e.message) ? "DocsBot did not answer within 10 seconds." : "Could not reach DocsBot.";
    }
    if (!problem) {
      await deps.admin.from("unit_workflow").update({ docsbot_notice_due_at: null, docsbot_notice_sent_at: deps.now().toISOString(), docsbot_notice_error: null }).eq("plate_no", plate);
      console.info(`[docsbot-notice] plate=${plate} sent`);
      return "sent";
    }
    const giveUp = attempts + 1 >= MAX_ATTEMPTS;
    await deps.admin.from("unit_workflow").update({ docsbot_notice_error: problem, ...(giveUp ? { docsbot_notice_due_at: null } : {}) }).eq("plate_no", plate);
    console.warn(`[docsbot-notice] plate=${plate} failed (${attempts + 1}/${MAX_ATTEMPTS}): ${problem}`);
    if (giveUp) await deps.alert(`DocsBot's "scan finished" notice for ${plate} could not be delivered after ${MAX_ATTEMPTS} tries (${problem}) Check DOCSBOT_NOTIFY_URL and the DocsBot routine.\n${appUrl(`/documents/${plate}`)}`).catch(() => undefined);
    return "failed";
  } catch (e) {
    console.warn(`[docsbot-notice] plate=${plate} error: ${e instanceof Error ? e.message.slice(0, 120) : "unknown"}`);
    return "failed";
  }
}

/** The 5-minute sync: every car whose notice is still due (a failed post, or one missed by a restart), 20 at most per run. */
export async function retryDocsBotNotices(deps: NoticeDeps = defaultNoticeDeps()): Promise<Record<NoticeOutcome, number>> {
  const out: Record<NoticeOutcome, number> = { off: 0, not_due: 0, busy: 0, sent: 0, failed: 0 };
  if (!deps.env.url || !deps.env.secret) { out.off = 1; return out; }
  const before = new Date(deps.now().getTime() - 60_000).toISOString();
  const { data } = await deps.admin.from("unit_workflow").select("plate_no").not("docsbot_notice_due_at", "is", null).lt("docsbot_notice_due_at", before).order("docsbot_notice_due_at").limit(20);
  for (const r of data ?? []) out[await maybeNotifyDocsBot(String(r.plate_no), deps)]++;
  return out;
}
