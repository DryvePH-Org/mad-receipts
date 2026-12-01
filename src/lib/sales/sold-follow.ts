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
