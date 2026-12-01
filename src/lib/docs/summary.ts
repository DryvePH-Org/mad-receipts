import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { handoffMap, type HandoffInfo } from "@/lib/transfers/handoff";
import { allRows } from "@/lib/supabase/select-all";

export type DocsTone = "zinc" | "blue" | "amber" | "emerald" | "purple";
export interface DocsSummary { label: string; tone: DocsTone; case: string | null }

/** Where each car's documents stand, in words every role can read (nothing about the papers themselves). Keyed by plate. */
export async function loadDocsSummaries(admin = createAdminClient()): Promise<Map<string, DocsSummary>> {
  const [{ data: folders }, { data: flows }, hand] = await Promise.all([
    allRows((from, to) => admin.from("unit_folders").select("plate_no, location, match_status, case_type, case_source, folder_id").order("plate_no").range(from, to)),
    allRows((from, to) => admin.from("unit_workflow").select("plate_no, docs_approved_at").order("plate_no").range(from, to)),
    handoffMap().catch(() => new Map<string, HandoffInfo>()), // the handoff is kept on the car's sale/transfer record
  ]);
  const flow = new Map((flows ?? []).map((f) => [f.plate_no, f]));
  const out = new Map<string, DocsSummary>();
  for (const f of folders ?? []) {
    const w = flow.get(f.plate_no), h = hand.get(f.plate_no);
    const caseLabel = f.case_source === "manual" ? f.case_type : null;
    let s: Omit<DocsSummary, "case">;
    if (h?.backAt) s = { label: "Papers done", tone: "emerald" };
    else if (h?.handedOffAt) s = { label: "With the processor", tone: "purple" };
    else if (f.location === "sold") s = { label: "In Sold, handoff next", tone: "blue" };
    else if (w?.docs_approved_at) s = { label: "Documents approved", tone: "emerald" };
    else if (f.match_status !== "linked" || !f.folder_id) s = { label: "Folder not linked", tone: "zinc" };
    else s = { label: "Documents in review", tone: "amber" };
    out.set(f.plate_no, { ...s, case: caseLabel });
  }
  return out;
}
