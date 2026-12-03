import "server-only";
import { getSettings } from "@/lib/data";
import { normalizePlate } from "@/lib/rules/plate";
import { createAdminClient } from "@/lib/supabase/admin";
import { isScanning } from "./bot-scan";
import type { Car } from "./car";
import { loadCar } from "./service";
import { handoffOf, isSoldCar } from "@/lib/transfers/handoff";
import { deriveStage, type Rule, type StageInput, type StageModel } from "./stage";
import { loadWorkflow } from "./workflow";

/** What the stage rules need to know about a car, worked out from what is already read (no database calls). */
export function stageInputOf(car: Car, workflow: { approvedAt: string | null; handoffAt: string | null; handoffReturnedAt: string | null }, settings: { print: { transmittalReceiver?: string | null } }, scanning: boolean): StageInput {
  const flagged = car.analysis.files.filter((r) => r.flags.length > 0 || r.types.some((t) => t === "id_unmatched" || t === "deed_unmatched")).length;
  return {
    linked: car.folder.match_status === "linked" && !!car.folder.folder_id, location: car.folder.location as "available" | "sold",
    filesTotal: car.files.length, pending: car.pending, failed: car.files.filter((f) => f.read_status === "failed").length, scanning,
    flaggedFiles: flagged,
    missingBefore: car.checklist.items.filter((i) => i.stage === "available" && !i.present && !i.optional).length,
    missingSold: car.checklist.items.filter((i) => i.stage === "sold" && !i.present && !i.optional).length,
    hasDeal: !!car.folder.deal_id || car.hasSale, // an AR deal, or a sale record
    approved: !!workflow.approvedAt, caseChosen: car.folder.case_source === "manual", handoffAt: workflow.handoffAt, returnedAt: workflow.handoffReturnedAt,
    receiver: settings.print.transmittalReceiver || "the receiver",
  };
}

/** What the stage rules need to know about a car, read from the database (the server actions use it). */
export async function loadStageInput(plate: string, admin = createAdminClient()): Promise<StageInput | null> {
  const key = normalizePlate(plate);
  const car = await loadCar(key, { admin });
  if (!car) return null;
  const [{ workflow }, settings, scanning] = await Promise.all([loadWorkflow(key, admin).catch(() => ({ workflow: { approvedAt: null, handoffAt: null, handoffReturnedAt: null } as { approvedAt: string | null; handoffAt: string | null; handoffReturnedAt: string | null } })), getSettings(), isScanning(key).catch(() => false)]);
  return stageInputOf(car, workflow, settings, scanning);
}

export async function stageFor(plate: string, admin = createAdminClient()): Promise<StageModel | null> {
  const input = await loadStageInput(plate, admin);
  return input ? deriveStage(input) : null;
}

/** The rules of the handoff steps: from the car's documents stage when it has a folder, otherwise from the handoff itself (a sold car with no folder goes through the transfer too). */
export async function handoffRules(plate: string): Promise<{ handoff: Rule; markReturned: Rule }> {
  const stage = await stageFor(plate);
  if (stage) return stage.rules;
  const h = await handoffOf(plate), out = !!h?.handedOffAt && !h.backAt;
  return {
    handoff: !(await isSoldCar(plate)) ? { allowed: false, reason: "Mark the car as Sold first.", adminOverride: false } : out ? { allowed: false, reason: "Already handed off.", adminOverride: false } : { allowed: true, reason: null },
    markReturned: out ? { allowed: true, reason: null } : { allowed: false, reason: h?.backAt ? "The papers are already back." : "The papers have not been handed off.", adminOverride: false },
  };
}
