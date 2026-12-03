import type { Hold, Purchase } from "./buy";
import type { Entry, Sale } from "./sell";

// Which tabs of the Buy and Sell sheets are copied into Gold Aces, and how each parsed row becomes a row of its table. Pure.

export type CopiedSheet = "buy" | "sell";
export type CopyKind = "purchases" | "hold" | "sold" | "entries";
export interface CopyTab { tab: string; kind: CopyKind }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Buy: every monthly purchase tab ("NOVEMBER 2026") and HOLD. Sell: every Sold tab (the monthly ones and the "Jan-Sept2026_Sold" ledger) and every Entries tab. */
export function copyTabs(sheet: CopiedSheet, names: string[]): CopyTab[] {
  return names.flatMap((tab): CopyTab[] => {
    const t = tab.trim();
    if (sheet === "buy") {
      if (/^hold$/i.test(t)) return [{ tab, kind: "hold" }];
      const m = /^([A-Za-z]+)\s+(\d{4})$/.exec(t);
      return m && MONTHS.includes(m[1].slice(0, 3).toLowerCase()) ? [{ tab, kind: "purchases" }] : [];
    }
    if (/_Sold$/i.test(t)) return [{ tab, kind: "sold" }];
    return /_Entries$/i.test(t) ? [{ tab, kind: "entries" }] : [];
  });
}

/** The tabs still to copy in a copy that began at `since`: every tab not copied since then, leaving out the ones that already failed in it. */
export function dueCopyTabs(tabs: CopyTab[], state: Map<string, string | null>, since: number, skip: string[] = []): CopyTab[] {
  return tabs.filter((t) => !skip.includes(t.tab) && (state.get(t.tab) ? Date.parse(state.get(t.tab)!) : -Infinity) < since);
}

export const TABLE: Record<CopyKind, string> = { purchases: "sheet_purchases", hold: "sheet_holds", sold: "sheet_sold_rows", entries: "sheet_sale_entries" };

export const purchaseRow = (p: Purchase) => ({
  tab: p.tab, row_no: p.row, purchase_date: p.date, unit: p.unit, plate_no: p.plate, price: p.price, price_text: p.priceText, agent_fee: p.agentFee, source: p.source, appraiser: p.appraiser,
  team: p.team, bank: p.bank, payoff: p.payoff, hold_amount: p.hold, color: p.color, mileage: p.mileage, fuel: p.fuel, transmission: p.transmission, reservation: p.reservation,
  raw: p.raw, problems: p.problems,
});

export const holdRow = (h: Hold) => ({
  row_no: h.row, since: h.since, unit: h.unit, plate_no: h.plate, purchaser: h.purchaser, hold_amount: h.holdAmount, lacking: h.lacking, bank: h.bank, out_date: h.out,
  agreed_price: h.agreedPrice, payoff: h.payoff, balance_to_client: h.balanceToClient, remarks: h.remarks, settled: h.settled,
  raw: h.raw, problems: h.problems,
});

/** `row` of a Sale counts from 0; the table keeps the sheet's own row number. */
export const soldRow = (s: Sale) => ({
  tab: s.tab, row_no: s.row + 1, plate_no: s.plate, unit: s.unit, transmission: s.transmission, salesman: s.salesman, marketing: s.marketing, listing_price: s.listingPrice,
  target_price: s.targetPrice, price_range: s.range, agreed_price: s.agreedPrice, reservation: s.reservation, reservation_date: s.reservationIso, reservation_date_text: s.reservationDate,
  partial: s.partial, partial_date: s.partialDate, full_payment: s.full, full_date: s.fullDate, financing_firm: s.financingFirm, financing_amount: s.financingAmount,
  trade_in_unit: s.tradeInUnit, trade_in_amount: s.tradeInAmount, balance: s.balance, release_date: s.releaseDate, source: s.source, status: s.status, buyer: s.buyer, contact: s.contact,
  deadline: s.deadline, note: s.note, kind: s.kind, raw: s.raw, problems: s.problems,
});

export const entryRow = (tab: string, e: Entry) => ({ tab, row_no: e.row, entry_date: e.date, status: e.status, client: e.client, unit: e.unit, plate_no: e.plate, source: e.source, salesman: e.salesman, raw: e.raw, problems: e.problems });
