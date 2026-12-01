import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/supabase/select-all";
import { createAdminClient } from "@/lib/supabase/admin";
import { stepsOf } from "@/lib/transfers/steps";
import { sheetSteps } from "./chat-plan";

// The SOLD INFORMATION sheet's colours and remarks move MAD's own transfer steps forward (yellow: with Sir Jep or back at MAD; green: released),
// so Documentation does not press the same buttons the sheet already shows. Only forward: a step MAD already has is never changed or taken back,
// and a car with no sale record in MAD is left alone. Run after every copy of the sheet.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
const noon = (day: string) => `${day}T04:00:00.000Z`; // noon in Manila

export interface StepChange { plate: string; row: number; steps: string[] }

type Sheet = { row_no: number; plate_no: string; state: string; remarks: string; need_to_do: string; daily_remarks: string; next_procedure: string; liaison: string; liaison_status: string; doc_status: string; date_sold: string | null };
type Sale = { id: string; plate_no: string; stage: string; sold_on: string | null; handed_off_at: string | null; back_at: string | null; released_on: string | null; delivered_on: string | null };

export async function followSheetSteps(opts: { apply: boolean }): Promise<StepChange[]> {
  const client = db();
  const [{ data: rows }, { data: sales }] = await Promise.all([
    allRows<Sheet>((from, to) => client.from("sheet_sold_info_rows").select("row_no, plate_no, state, remarks, need_to_do, daily_remarks, next_procedure, liaison, liaison_status, doc_status, date_sold").neq("plate_no", "").order("row_no").range(from, to)),
    allRows<Sale>((from, to) => client.from("car_sales").select("id, plate_no, stage, sold_on, handed_off_at, back_at, released_on, delivered_on").eq("is_reference", false).neq("stage", "cancelled").order("id").range(from, to)),
  ]);
  // the car's latest sale, and the sheet's latest row for it (a car sold twice has two rows)
  const sale = new Map<string, Sale>();
  for (const s of sales ?? []) { const have = sale.get(s.plate_no); if (!have || (s.sold_on ?? "") > (have.sold_on ?? "")) sale.set(s.plate_no, s); }
  const sheet = new Map<string, Sheet>();
  for (const r of rows ?? []) { const have = sheet.get(r.plate_no); if (!have || r.row_no > have.row_no) sheet.set(r.plate_no, r); }

  const now = new Date().toISOString();
  const out: StepChange[] = [];
  for (const [plate, r] of sheet) {
    const s = sale.get(plate);
    if (!s) continue;
    const told = sheetSteps({ state: r.state, remarks: r.remarks, needToDo: r.need_to_do, daily: r.daily_remarks, next: r.next_procedure, liaison: r.liaison, liaisonStatus: r.liaison_status, docStatus: r.doc_status, dateSold: r.date_sold });
    const have = stepsOf({ handedOffAt: s.handed_off_at, backAt: s.back_at, releasedOn: s.released_on, deliveredOn: s.delivered_on, stage: s.stage }).steps;
    const done = (k: string) => have.find((x) => x.key === k)?.done ?? false;
    const patch: Record<string, unknown> = {}, steps: string[] = [];
    const from = `From the SOLD INFORMATION sheet, row ${r.row_no}.`;
    // a step with no day written is never given today's date: a later step (the stage) already marks it done. Only "with Sir Jep" has no stage of its
    // own, so when it is the furthest step the sheet tells, it is recorded today (the page then reminds every 3 days until the papers are back).
    const furthest = told.released ? "released" : told.back ? "back" : told.out ? "out" : null;
    if (told.out && !done("out") && (told.out.on || furthest === "out")) { patch.handed_off_at = told.out.on ? noon(told.out.on) : now; patch.handoff_note = from; patch.last_reminded_at = now; steps.push(`with Sir Jep${told.out.on ? ` since ${told.out.on}` : ""}`); }
    if (told.back && !done("back")) { if (told.back.on) patch.back_at = noon(told.back.on); patch.originals_at = "on hand at MAD"; patch.stage = "transferred"; steps.push(`back at MAD${told.back.on ? ` on ${told.back.on}` : ""}`); }
    if (told.released && !done("released")) {
      patch.stage = "released";
      if (told.released.on) patch.released_on = told.released.on;
      if (told.released.to) { patch.originals_at = `with ${told.released.to}`; patch.next_step = `Released to ${told.released.to}${told.released.on ? ` on ${told.released.on}` : ""}`; }
      steps.push(`released${told.released.on ? ` on ${told.released.on}` : ""}${told.released.to ? ` to ${told.released.to}` : ""}`);
    }
    if (!steps.length) continue;
    out.push({ plate, row: r.row_no, steps });
    if (opts.apply) await client.from("car_sales").update({ ...patch, updated_at: now }).eq("id", s.id);
  }
  return out;
}
