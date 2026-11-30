import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { plateKey } from "@/lib/docsbible/normalize";
import { appUrl } from "@/lib/notify";
import { createAdminClient } from "@/lib/supabase/admin";
import { docsBotAuth } from "./bot-add";
import type { Car } from "./car";
import { buildDocsBotNotice } from "./docsbot-notice";
import { PLATE_INPUT } from "./service";

// GET /api/bot/docs/status?plate=ZZT0002 (or ?scan_job_id=docs_scan-f27840542b): DocsBot asks how a car's scan stands. Read only; the same
// DOCSBOT_API_TOKEN as the upload. Counts and paper names only: no photo links, no names of people, no ID or document numbers.

export interface StatusDeps {
  admin: SupabaseClient;
  loadCar: (plate: string) => Promise<Car | null>;
  now: () => Date;
}

export function defaultStatusDeps(): StatusDeps {
  const admin = createAdminClient() as unknown as SupabaseClient;
  return { admin, loadCar: async (plate) => (await import("./service")).loadCar(plate, { admin: admin as never }), now: () => new Date() };
}

/** A few requests a minute is plenty for a bot that checks one car at a time (this server process only). */
const LIMIT = 30;
let rate: { start: number; count: number } = { start: 0, count: 0 };
export function resetStatusLimit() { rate = { start: 0, count: 0 }; }

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleBotStatus(request: Request, given?: StatusDeps): Promise<Response> {
  const auth = docsBotAuth(request.headers.get("authorization"), process.env.DOCSBOT_API_TOKEN);
  if (auth === "disabled") return json({ ok: false, error: "DocsBot upload is not set up on this server." }, 503);
  if (auth === "unauthorized") return json({ ok: false, error: "The DocsBot token was missing or wrong." }, 401);
  const deps = given ?? defaultStatusDeps(); // the database only after the token: nothing is opened for a request that is refused
  const t = deps.now().getTime();
  if (t - rate.start > 60_000) rate = { start: t, count: 0 };
  if (++rate.count > LIMIT) return json({ ok: false, error: "Too many requests. Try again in a minute." }, 429);

  const url = new URL(request.url);
  const jobId = (url.searchParams.get("scan_job_id") ?? "").trim();
  let plate = plateKey(url.searchParams.get("plate") ?? "");
  if (jobId) {
    if (!/^docs_scan-[0-9a-f]{10}$/.test(jobId)) return json({ ok: false, error: "That is not a scan job id." }, 400);
    const { data: job } = await deps.admin.from("grokbot_jobs").select("plate_no").eq("id", jobId).maybeSingle();
    if (!job?.plate_no) return json({ ok: false, error: "That scan job was not found." }, 404);
    plate = String(job.plate_no);
  }
  if (!PLATE_INPUT.test(plate)) return json({ ok: false, error: "Send ?plate= (like ZZT0002) or ?scan_job_id=." }, 400);

  const car = await deps.loadCar(plate);
  if (!car) return json({ ok: false, error: "This car has no document folder in MAD." }, 404);
  const [{ data: jobs }, { data: wf }] = await Promise.all([
    deps.admin.from("grokbot_jobs").select("id, status, created_at, completed_at").eq("action", "docs_scan").eq("plate_no", plate).order("created_at", { ascending: false }).limit(10),
    deps.admin.from("unit_workflow").select("scan_notified_at, docsbot_notice_sent_at, docs_approved_at").eq("plate_no", plate).maybeSingle(),
  ]);
  const running = (jobs ?? []).some((j) => j.status === "queued" || j.status === "sent");
  const n = buildDocsBotNotice(car, [], deps.now());
  return json({
    ok: true, plate, unit_url: appUrl(`/documents/${plate}`),
    finished: car.pending === 0 && !running,
    photos_total: n.photos_total, photos_pending: car.pending, photos_read: n.photos_read, photos_failed: n.photos_failed,
    files_to_check: n.files_to_check, lookalikes: n.lookalikes, papers_missing: n.papers_missing,
    jobs: (jobs ?? []).map((j) => ({ id: j.id, status: j.status, created_at: j.created_at, completed_at: j.completed_at })),
    scan_notified_at: wf?.scan_notified_at ?? null, docsbot_notice_sent_at: wf?.docsbot_notice_sent_at ?? null, approved: !!wf?.docs_approved_at,
  });
}
