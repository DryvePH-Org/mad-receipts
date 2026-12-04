import { sameBuyer } from "./match";

// What the Sold tabs of the Sell sheet (MAD Consolidated: "Dec2026_Sold", written by the AR bot in Telegram) say about each car right now: its latest row
// is its latest sale. Pure (tested); sold-follow-server.ts applies it to the car's status in Car Inventory and to its sale record.

export interface SoldRowFacts {
  tab: string; row: number; plate: string; status: string; salesman: string[]; buyer: string; agreedPrice: number | null;
  reservationDate: string | null; releaseDate: string | null; financing: string; marketing?: string[];
}

export interface SoldFollow {
  plate: string; tab: string; row: number;
  /** Sold (fully paid), Reserved (money in, balance left), or null (the latest row is a cancelled sale: nothing to follow) */
  want: "Sold" | "Reserved" | null;
  /** the day it became so: released (sold) or reserved */
  day: string | null;
  agent: string | null; buyer: string; agreedPrice: number | null; soldOn: string | null; financing: string | null;
  payStatus: "paid" | "partial" | null;
  /** buyers of this car's cancelled rows (not the latest buyer): a sale record in MAD for one of them is a sale that did not happen */
  cancelledBuyers: string[];
}

/** The same buyer: sameBuyer's rule, or a one-word name that is the first word of the full one ("SHERICO" and "SHERICO CASTILLO VICEDA"). */
export function sameBuyerLoose(a: string | null | undefined, b: string | null | undefined): boolean {
  if (sameBuyer(a, b)) return true;
  const w = (s: string | null | undefined) => String(s ?? "").toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter((x) => x.length > 1);
  const x = w(a), y = w(b);
  return (x.length === 1 && y.length > 1 && y[0] === x[0]) || (y.length === 1 && x.length > 1 && x[0] === y[0]);
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * The same buyer with a typo or a short form ("PAZZIUAGAN" and "PAZZINAGAN", "CARLO FAJARDO" and "CARLOS L. FAJARDO JR."): every word of the shorter name
 * (initials and JR/SR left out) is within one letter of a word of the other, two letters for words of six or more, and at least two words match.
 * A different first name ("PAOLO CUA" and "RODRIGO CUA JR.") is not a typo.
 */
export function typoSameBuyer(a: string | null | undefined, b: string | null | undefined): boolean {
  const w = (s: string | null | undefined) => String(s ?? "").toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter((x) => x.length > 1 && !["JR", "SR", "II", "III"].includes(x));
  const x = w(a), y = w(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2) return false;
  return short.every((s) => long.some((l) => editDistance(s, l) <= (Math.min(s.length, l.length) >= 6 ? 2 : 1)));
}

/** Another person, not the same buyer spelled differently: a record taken over by them must not keep the earlier buyer's address, contact or agent (NDZ7659). */
export function otherBuyer(before: string | null | undefined, after: string | null | undefined): boolean {
  return !!before?.trim() && !!after?.trim() && !sameBuyerLoose(before, after) && !typoSameBuyer(before, after);
}

/**
 * The day the car was released to this buyer: the release date of the newest Sold-tab row of the same car and buyer. This is the SOLD INFORMATION sheet's
 * DATE SOLD (NDZ7659: reserved 11/23, released 11/26, and the sheet says 11/26). Null until the car is released; then the reservation date is the date sold.
 */
export function releaseDayOf(rows: readonly { tab: string; row: number; plate: string; buyer: string; releaseDate: string | null }[], plate: string, buyer: string | null): string | null {
  if (!buyer?.trim()) return null;
  const same = rows.filter((r) => r.plate === plate && r.releaseDate && (sameBuyerLoose(r.buyer, buyer) || typoSameBuyer(r.buyer, buyer)));
  return same.sort((a, b) => tabOrder(b.tab) - tabOrder(a.tab) || b.row - a.row)[0]?.releaseDate ?? null;
}

/**
 * MAD's cancelled record of this row's sale (made from this very row, or of the same buyer): the Sold tab alone never makes it again
 * (CBD5045: the passbook's red row cancelled it while the Sold tab still reads FULLY PAID); a person checks the two sheets.
 */
export function cancelledInMad<T extends { buyer: string | null; source_key: string | null }>(f: Pick<SoldFollow, "tab" | "row" | "buyer">, cancelled: readonly T[]): T | null {
  return cancelled.find((s) => s.source_key === `sold|${f.tab}|${f.row}`) ?? (f.buyer ? cancelled.find((s) => sameBuyerLoose(s.buyer, f.buyer) || typoSameBuyer(s.buyer, f.buyer)) : undefined) ?? null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Newer tabs rank higher: "Dec2026_Sold" above "Nov2026_Sold"; a year's "Jan-Sept2026_Sold" just below that year's January. */
export function tabOrder(tab: string): number {
  const t = tab.trim();
  const ledger = /^Jan-[A-Za-z]+(\d{4})_Sold$/i.exec(t);
  if (ledger) return Number(ledger[1]) * 100;
  const m = /^([A-Za-z]+?)(\d{4})_Sold$/i.exec(t);
  const month = m ? MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1 : 0;
  return m && month > 0 ? Number(m[2]) * 100 + month : 0;
}

/** Each car's latest row of the Sold tabs, read as the state it stands for. */
export function followSold(rows: SoldRowFacts[]): SoldFollow[] {
  const latest = new Map<string, SoldRowFacts>();
  const cancelled = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.plate) continue;
    if (/CANCEL/i.test(r.status) && r.buyer.trim()) cancelled.set(r.plate, [...(cancelled.get(r.plate) ?? []), r.buyer.trim().toUpperCase()]);
    const have = latest.get(r.plate);
    if (!have || tabOrder(r.tab) > tabOrder(have.tab) || (tabOrder(r.tab) === tabOrder(have.tab) && r.row > have.row)) latest.set(r.plate, r);
  }
  return [...latest.values()].map((r) => {
    const status = r.status.trim().toUpperCase();
    const want = /FULLY PAID|RELEASED|LOAN RELEASED/.test(status) ? "Sold" : /RESERV|PARTIAL|DOWN/.test(status) ? "Reserved" : null;
    return {
      plate: r.plate, tab: r.tab, row: r.row, want,
      day: want === "Sold" ? r.releaseDate ?? r.reservationDate : want === "Reserved" ? r.reservationDate : null,
      agent: r.salesman.map((s) => s.trim().toUpperCase()).filter(Boolean)[0] ?? null,
      buyer: r.buyer.trim().toUpperCase(), agreedPrice: r.agreedPrice, soldOn: r.reservationDate ?? r.releaseDate,
      financing: r.financing.trim().toUpperCase() || null, payStatus: want === "Sold" ? "paid" : want === "Reserved" ? "partial" : null,
      cancelledBuyers: [...new Set(cancelled.get(r.plate) ?? [])].filter((b) => !sameBuyerLoose(b, r.buyer)),
    };
  });
}
