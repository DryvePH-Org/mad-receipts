import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { appsScriptCall } from "@/lib/google/apps-script";
import { isPrivateSheet, isTable, loadRows } from "./sheets";

// What the copy buttons share (Buy, Sell and Payments): read several tabs at once, skip a tab that has not changed, and replace a tab's rows in one step.

/** Change this when a parser changes, so the next copy reads every tab again instead of skipping the ones whose cells did not change. */
export const PARSER_VERSION = "2026-12-02"; // the passbook's SPLIT column, trade-ins, balance, remarks and row colours

/** A fingerprint of a tab's cells (and of the parsers): the same fingerprint as the last copy means the tab has not changed. */
export const fingerprint = (cells: string[][]) => createHash("sha256").update(PARSER_VERSION).update(JSON.stringify(cells)).digest("hex");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Google and the bridge sometimes fail for a moment: one more try after a short wait. */
async function twice<T>(load: () => Promise<T>): Promise<T> {
  try { return await load(); } catch { await wait(1500); return load(); }
}

export type TabRead = { rows: string[][]; /** each row's fill, when asked for (colors) and the bridge can tell */ colors?: string[]; error?: undefined } | { rows?: undefined; colors?: undefined; error: string };

/**
 * The cells of several tabs. A private sheet is read in one call to the bridge (sheets.getMany opens the spreadsheet once, the slow part); an older bridge without
 * that action, or a sheet shared by link, is read tab by tab, all at the same time. One tab failing never stops the others.
 */
export async function readTabsAtOnce(sheetId: string, tabs: string[], opts: { colors?: boolean | "row" } = {}): Promise<Map<string, TabRead>> {
  const out = new Map<string, TabRead>();
  if (tabs.length === 0) return out;
  if (isPrivateSheet(sheetId)) {
    try {
      const got = await twice(() => appsScriptCall<{ tab: string; rows?: string[][]; colors?: string[]; error?: string }[]>("sheets.getMany", { spreadsheetId: sheetId, tabs, ...(opts.colors ? { colors: true } : {}) }));
      for (const g of got) out.set(g.tab, isTable(g.rows) ? { rows: g.rows, colors: g.colors } : { error: g.error ?? "the bridge answered something that is not a table" });
      if (tabs.every((t) => out.has(t))) return out;
    } catch (e) {
      if (!/unknown action/i.test(e instanceof Error ? e.message : "")) { for (const t of tabs) out.set(t, { error: e instanceof Error ? e.message : "could not be read" }); return out; }
      // the bridge has not been updated yet: read the tabs one by one below
    }
  }
  await Promise.all(tabs.filter((t) => !out.has(t)).map(async (t) => {
    try { out.set(t, { rows: await twice(() => loadRows(sheetId, t)) }); } catch (e) { out.set(t, { error: e instanceof Error ? e.message : "could not be read" }); }
  }));
  return out;
}

/** Replaces the rows of one tab in one step (all or nothing), and checks that every row went in. */
export async function replaceTabRows(client: SupabaseClient, table: string, tab: string, rows: Record<string, unknown>[]): Promise<number> {
  const { data, error } = await client.rpc("replace_sheet_rows", { p_table: table, p_tab: tab, p_rows: rows });
  if (error) throw new Error(error.message);
  const n = Number(data);
  if (n !== rows.length) throw new Error(`only ${n} of ${rows.length} rows were saved`);
  return n;
}
