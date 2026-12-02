import { bankTabInfo, isInLieuTab, salesTabInfo } from "./parse";

// Which tabs of the payments sheet to copy, and when. Pure.
const DAY_MS = 20 * 3_600_000; // "daily": a little under 24 h, so the run at the same hour tomorrow always counts

export interface Wanted { tab: string; kind: "bank" | "sales" | "inlieu"; month: string | null }

export function wantedTabs(names: string[]): Wanted[] {
  return names.flatMap((tab): Wanted[] => {
    if (isInLieuTab(tab)) return [{ tab, kind: "inlieu", month: null }]; // one tab for the whole year: copied like the current month
    const b = bankTabInfo(tab); if (b) return [{ tab, kind: "bank", month: b.month }];
    const s = salesTabInfo(tab); return s ? [{ tab, kind: "sales", month: s.month }] : [];
  });
}

/**
 * Which tabs to copy now. A tab never copied comes first (the first fill of the year). After that only the CURRENT month is copied again, once a day;
 * the older months stay as they were. A manual refresh copies every tab (in batches: `since`).
 */
export function dueTabs(wanted: Wanted[], state: Map<string, { synced_at: string | null }>, today: string, now: number, force = false, since: number | null = null, skip: string[] = []): Wanted[] {
  const age = (t: Wanted) => { const s = state.get(t.tab)?.synced_at; return s ? now - Date.parse(s) : Infinity; };
  const current = (t: Wanted) => t.kind === "inlieu" || t.month === today.slice(0, 7);
  // a manual refresh in batches: every tab not copied since the refresh began (the ones that already failed in it are left out)
  if (since !== null) return wanted.filter((t) => !skip.includes(t.tab) && (!state.get(t.tab)?.synced_at || Date.parse(state.get(t.tab)!.synced_at!) < since)).sort((a, b) => (b.month ?? "").localeCompare(a.month ?? ""));
  return wanted.filter((t) => force || age(t) === Infinity || (current(t) && age(t) > DAY_MS))
    .sort((a, b) => (age(a) === Infinity ? 0 : 1) - (age(b) === Infinity ? 0 : 1) || (b.month ?? "").localeCompare(a.month ?? ""));
}
