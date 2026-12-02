import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { appUrl, notify, type NotifyInput } from "@/lib/notify";
import { docsBridge, type DocsBridge } from "../bridge";
import { DOCSBOT_ACTOR_ID } from "../bot-add";
import { OcrUnavailable, readLines, type OcrLine } from "./client";
import { REQUIRED, type OrcrKind } from "./fields";
import { readOrcr, type OrcrReading } from "./orcr";

// The OCR queue (Docs/OCR_READER_DESIGN.md): one OR or CR at a time goes to the OCR container; what it read waits for a person to check
// ('to_check'). The values are kept in details.ocr; they become the paper's reading only when a person confirms them (./confirm.ts).
// Started after an upload and by the 5-minute sync run; a photo stuck in 'reading' (a restart mid-read) is put back after 10 minutes.

export interface OcrDeps {
  admin: ReturnType<typeof createAdminClient>;
  bridge: Pick<DocsBridge, "preview">;
  lines: (image: { base64: string; mime: string }) => Promise<OcrLine[]>;
  tell: (input: NotifyInput) => Promise<unknown>;
  now?: () => Date;
}

export const defaultOcrDeps = (): OcrDeps => ({ admin: createAdminClient(), bridge: docsBridge(), lines: (image) => readLines(image), tell: notify });

const STUCK_MS = 10 * 60_000;
const PREVIEW = 1600;
const READ = new Map<string, OrcrKind>([["official_receipt", "or"], ["certificate_of_registration", "cr"]]);

interface Waiting { id: string; plate_no: string; drive_file_id: string; doc_types: string[]; doc_types_source: string; archive: string | null; archive_tag: string | null; uploaded_by: string | null }

/** The OR or CR a waiting photo is, or null: only those are read. */
function kindOf(f: Waiting): OrcrKind | null {
  if (f.archive === "transfer") return f.archive_tag === "OR" ? "or" : f.archive_tag === "CR" ? "cr" : null;
  if (f.archive || f.doc_types_source !== "manual" || f.doc_types.length !== 1) return null;
  return READ.get(f.doc_types[0]) ?? null;
}

let running: Promise<{ read: number }> | null = null;

/** Reads every waiting OR/CR, one at a time. One loop per server: a second call while it runs joins it. */
export function runOcrQueue(deps: OcrDeps = defaultOcrDeps()): Promise<{ read: number }> {
  running ??= loop(deps).finally(() => { running = null; });
  return running;
}

async function loop(deps: OcrDeps): Promise<{ read: number }> {
  const now = () => (deps.now?.() ?? new Date());
  await deps.admin.from("folder_files").update({ read_status: "pending" }).eq("read_status", "reading").lt("read_at", new Date(now().getTime() - STUCK_MS).toISOString());
  let read = 0;
  const skipped = new Set<string>();
  for (;;) {
    // only OR and CR photos are looked for: photos nobody has named yet (DocsBot, Drive) also wait as 'pending' and must never hide them
    const cols = "id, plate_no, drive_file_id, doc_types, doc_types_source, archive, archive_tag, uploaded_by, created_at";
    const lists = await Promise.all([
      deps.admin.from("folder_files").select(cols).eq("read_status", "pending").eq("doc_types_source", "manual").contains("doc_types", ["official_receipt"]).order("created_at").limit(20),
      deps.admin.from("folder_files").select(cols).eq("read_status", "pending").eq("doc_types_source", "manual").contains("doc_types", ["certificate_of_registration"]).order("created_at").limit(20),
      deps.admin.from("folder_files").select(cols).eq("read_status", "pending").eq("archive", "transfer").in("archive_tag", ["OR", "CR"]).order("created_at").limit(20),
    ]);
    const found = lists.flatMap((l) => (l.data ?? []) as (Waiting & { created_at: string })[]).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const next = found.find((f) => !skipped.has(f.id) && kindOf(f));
    if (!next) return { read };
    skipped.add(next.id);
    // claim it: another run (or another server) that got here first wins, and this one goes on to the next photo
    const { data: claimed } = await deps.admin.from("folder_files").update({ read_status: "reading", read_at: now().toISOString() }).eq("id", next.id).eq("read_status", "pending").select("id");
    if (!claimed?.length) continue;
    const kind = kindOf(next)!;
    let ocr: OrcrReading & { unavailable?: boolean };
    try {
      const picture = await deps.bridge.preview(next.drive_file_id, PREVIEW);
      ocr = readOrcr(kind, await deps.lines({ base64: picture.base64, mime: picture.mimeType }));
    } catch (err) {
      // OCR is off, down or slow, or Drive could not give the picture: the person types the details from the paper
      ocr = { layout: "unknown", values: {}, unsure: [], unavailable: true };
      if (!(err instanceof OcrUnavailable)) console.info(`[ocr] file=${next.id} could not be read: ${err instanceof Error ? err.message : "unknown"}`);
    }
    // only if it is still this run's: a person may have changed what the paper is while it was read
    const { data: done } = await deps.admin.from("folder_files").update({ read_status: "to_check", read_by: "ocr", read_at: now().toISOString(), details: { detections: [], ocr } as never }).eq("id", next.id).eq("read_status", "reading").select("id");
    if (!done?.length) continue;
    read++;
    const filled = Object.keys(ocr.values).length;
    const toLook = new Set([...ocr.unsure, ...REQUIRED[kind].filter((f) => !ocr.values[f])]).size;
    const person = next.uploaded_by && next.uploaded_by !== DOCSBOT_ACTOR_ID ? next.uploaded_by : null;
    await deps.tell({
      category: "paper_to_check", dedupe: `check:${next.id}`, ...(person ? { userIds: [person] } : {}),
      text: `🔎 Check the ${kind.toUpperCase()} of ${next.plate_no}\n${filled ? `${filled} details read, ${toLook} to look at` : "It could not be read: type the details from the paper"}\n${appUrl(`/documents/${next.plate_no}`)}`,
    }).catch(() => undefined);
  }
}

/**
 * Photos that came with no type (DocsBot, or put straight into the car's Drive folder) wait until someone says what they are: Buying and
 * Documentation are told once a day per car.
 */
export async function tellUntyped(admin: OcrDeps["admin"], plate: string, tell: OcrDeps["tell"] = notify, today: string = new Date().toISOString().slice(0, 10)): Promise<void> {
  const { data } = await admin.from("folder_files").select("id, doc_types, doc_types_source, archive").eq("plate_no", plate).eq("read_status", "pending");
  const n = ((data ?? []) as Pick<Waiting, "doc_types" | "doc_types_source" | "archive">[]).filter((f) => !f.archive && f.doc_types_source !== "manual").length;
  if (!n) return;
  await tell({ category: "paper_to_check", dedupe: `pick:${plate}:${today}`, text: `📎 Say what these papers are: ${n} new on ${plate}\n${appUrl(`/documents/${plate}`)}` }).catch(() => undefined);
}
