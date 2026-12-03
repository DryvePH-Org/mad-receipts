import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { readAnswer, type SoldSheetDetails, type SoldSheetKind } from "./request-plan";

// The SOLD INFORMATION sheet's requests (made by auto.ts when staff approve, upload or release in Gold Aces): the grokbot's answer, and the list of them.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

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
  let q = client.from("sold_sheet_requests").select("id, plate_no, kind, details, status, summary, flags, error, created_at, answered_at, created_by").neq("status", "draft").order("created_at", { ascending: false }).limit(limit);
  if (plate) q = q.eq("plate_no", plate);
  const { data, error } = await q;
  if (error || !data?.length) return [];
  const people = [...new Set(data.map((r) => r.created_by as string | null).filter((x): x is string => !!x))];
  const { data: names } = people.length ? await client.from("profiles").select("id, full_name").in("id", people) : { data: [] as { id: string; full_name: string | null }[] };
  const name = new Map((names ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? null]));
  return data.map((r) => ({ id: r.id as string, plate: r.plate_no as string, kind: r.kind as SoldSheetKind, status: r.status as string, summary: (r.summary as string | null) ?? null, flags: (r.flags as string[]) ?? [], error: (r.error as string | null) ?? null, createdAt: r.created_at as string, answeredAt: (r.answered_at as string | null) ?? null, by: r.created_by ? name.get(r.created_by as string) ?? null : null, files: ((r.details as SoldSheetDetails | null)?.file_ids ?? []).length }));
}
