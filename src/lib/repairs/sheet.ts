// The REPAIRS tab of the repairs Google Sheet: a copy of car_repairs, written by MAD only (the database stays the one record). Pure code (sheet-server.ts writes it).
// One row per job, oldest first, so a job keeps its row for good: new jobs go at the bottom, and a column typed to the right of these stays beside its job.

import { displayText, type Repair } from "./model";

export const REPAIRS_TAB = "REPAIRS";

export const SHEET_HEADER = [
  "BOT ID", "REPORTED ON", "PLATE", "YEAR", "CAR", "PROBLEM", "SOLUTION / NOTES", "SUPPLIER", "COMPANY", "TIMELINE", "STATUS",
  "APPROVAL", "APPROVED BY", "DECIDED AT", "REJECT REASON", "DISPLAY", "REPORTED BY", "LAST UPDATE",
] as const;

const APPROVAL = { pending: "PENDING", approved: "APPROVED", rejected: "REJECTED" } as const;
// dates as 2026-11-05 and times as 2026-11-05 13:27 (Manila): the bridge keeps text starting with a digit as typed, so Google never turns them into its own dates
const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : (v ?? ""));
const when = (v: string | null) => (v ? new Date(new Date(v).getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ") : "");

/** The tab's rows: the header, then every job oldest first. `lastAt` is the time of each job's latest event (by job id). */
export function sheetRows(jobs: Repair[], lastAt: Map<string, string>): string[][] {
  const sorted = [...jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.key ?? a.id).localeCompare(b.key ?? b.id));
  return [
    [...SHEET_HEADER],
    ...sorted.map((r) => [
      r.key ?? r.id, day(r.happenedOn ?? r.happenedRaw ?? r.createdAt), r.plate, r.ym ?? "", r.vehicle ?? r.brand ?? "", r.problem ?? "", r.solution ?? "", r.supplier ?? "", r.company ?? "",
      r.estTimeline ?? "", r.status ?? "", APPROVAL[r.approval], r.approvedBy ?? "", when(r.approvedAt), r.rejectReason ?? "", displayText(r.canDisplay), r.reportedBy ?? "",
      when(lastAt.get(r.id) ?? r.approvedAt ?? r.createdAt),
    ]),
  ];
}

/**
 * What to write so the tab shows `want`: null when it already does. Only the columns MAD owns are compared (a column added to the right is left alone);
 * rows past the end of `want` that still hold MAD's cells are blanked.
 */
export function rowsToWrite(have: string[][], want: string[][]): string[][] | null {
  const width = SHEET_HEADER.length, cut = (row: string[] | undefined) => Array.from({ length: width }, (_, i) => (row?.[i] ?? "").trim());
  const same = (a: string[], b: string[]) => a.every((x, i) => x === b[i]);
  const extra = Math.max(0, have.length - want.length);
  const out = [...want.map(cut), ...Array.from({ length: extra }, () => cut([]))];
  return out.every((row, i) => same(row, cut(have[i]))) ? null : out;
}
