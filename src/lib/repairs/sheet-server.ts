import "server-only";
import { docsDb } from "@/lib/docsbible/review-server";
import { createSheetsClient, type SheetsClient } from "@/lib/google/sheets";
import { allRows } from "@/lib/supabase/select-all";
import { loadRepairsOrThrow } from "./server";
import { REPAIRS_TAB, rowsToWrite, sheetRows } from "./sheet";

// The repairs Google Sheet follows the database: right after each save (report, decision, update), and again with the 5-minute scheduled job,
// which also catches up a write that failed (Google slow or down). The database is saved first and never waits for the sheet.
// Env: REPAIRS_SHEET_ID (the sheet; it needs a tab named REPAIRS and must be listed in the Apps Script bridge's ALLOWED_SHEET_IDS). Empty: nothing is written.

const sheetId = () => (process.env.REPAIRS_SHEET_ID ?? "").trim();
export const repairsSheetConfigured = () => !!sheetId();

/** Makes the REPAIRS tab match the database. Reads the tab first and writes only when something differs. */
export async function syncRepairsSheet(client: SheetsClient = createSheetsClient()): Promise<{ written: boolean; jobs: number } | { skipped: string }> {
  const id = sheetId();
  if (!id) return { skipped: "REPAIRS_SHEET_ID is not set" };
  const jobs = await loadRepairsOrThrow();
  const { data: events, error } = await allRows((from, to) => docsDb().from("repair_events").select("id, repair_id, at").order("id").range(from, to));
  if (error) throw new Error(`Could not read the repair history: ${error.message}`);
  const lastAt = new Map<string, string>();
  for (const e of (events ?? []) as { repair_id: string; at: string }[]) if ((lastAt.get(e.repair_id) ?? "") < e.at) lastAt.set(e.repair_id, e.at);
  const range = `'${REPAIRS_TAB}'`;
  const have = await client.getValues(id, range);
  if (!jobs.length && have.length > 1) return { skipped: "the database answered no jobs while the sheet has some: nothing was changed" };
  const out = rowsToWrite(have, sheetRows(jobs, lastAt));
  if (out) await client.updateValues(id, `${range}!A1`, out);
  return { written: !!out, jobs: jobs.length };
}

let running: Promise<void> | null = null, again = false;

/** After a save: the sheet follows in the background (one write at a time; saves made meanwhile go in the next one). Never throws. */
export function queueRepairsSheet(): void {
  if (!repairsSheetConfigured()) return;
  if (running) { again = true; return; }
  running = (async () => {
    do {
      again = false;
      await syncRepairsSheet().catch((e) => console.warn(`[repairs-sheet] ${e instanceof Error ? e.message : "unknown"} (the 5-minute job will try again)`));
    } while (again);
  })().finally(() => { running = null; });
}
