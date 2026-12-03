import { sameBuyer } from "../sales/match";
import { salesTabInfo, type RowState, type SalePayment } from "./parse";

// From the payments of a monthly SALES MONITORING tab to the sale records of Gold Aces. The sheet is the source: the buyer, the price, the date and the
// payment of a sale follow it; the transfer fields of the record (liaison, stage, originals...) are never touched. Pure.

export interface ExistingSale { id: string; plate: string; buyer: string | null; sourceKey: string | null; stage: string | null; handedOff?: boolean }
export type PayStatus = "unpaid" | "partial" | "paid" | "loan_released";

export interface SalePlan {
  plate: string; buyer: string; agreedPrice: number | null; soldOn: string | null; financing: string | null; paid: number; status: PayStatus;
  /** create: a new record; update: the record this sheet row made before, the one with the same buyer, or (the sheet wins) the one another buyer had; skip: nothing usable on the row */
  action: "create" | "update" | "skip"; saleId: string | null; sourceKey: string; reason?: string;
  payments: SalePayment[]; arMissing: number;
}

export const saleKey = (tab: string, plate: string) => `sheet|${tab}|${plate}`;

/** What the buyer (and the lender) paid: a split is Gold Aces passing the money on to KMA, never money in. */
export const moneyIn = (list: SalePayment[]): number => Math.round(list.filter((p) => p.stage !== "split").reduce((n, p) => n + p.amount, 0) * 100) / 100;

/** Paid in full when what came in covers the price; a financed sale stays "partly paid" until the lender's payout is there. */
export function statusOf(paid: number, agreed: number | null, financed: boolean, lenderPaid: boolean): PayStatus {
  if (paid <= 0) return "unpaid";
  if (agreed !== null && paid + 0.5 >= agreed) return financed && lenderPaid ? "loan_released" : "paid";
  return "partial";
}

/** Before migration 94 (no whole-row copy): one tab's rows on their own. */
export function planSales(pays: SalePayment[], existing: ExistingSale[]): SalePlan[] {
  const groups = new Map<string, SalePayment[]>();
  for (const p of pays) if (p.plate && p.amount > 0) groups.set(`${p.tab}\u0000${p.plate}`, [...(groups.get(`${p.tab}\u0000${p.plate}`) ?? []), p]);
  const plans: SalePlan[] = [];
  for (const list of groups.values()) {
    const first = list[0], plate = first.plate;
    const buyer = (list.find((p) => p.buyer)?.buyer ?? "").trim().toUpperCase();
    const agreed = list.map((p) => p.agreedPrice).find((v) => v !== null && v > 0) ?? null;
    const dates = list.map((p) => p.date).filter((d): d is string => !!d).sort();
    const paid = moneyIn(list);
    const financing = list.find((p) => p.stage === "financing")?.bank?.toUpperCase() || null;
    const key = saleKey(first.tab, plate);
    const mine = existing.filter((e) => e.plate === plate && e.stage !== "cancelled");
    // the sheet's spelling of a name often differs from the typed one (LIU / LILI), so a record that a hand-typed deal made for this plate is this sale too
    const known = mine.find((e) => e.sourceKey === key) ?? mine.find((e) => sameBuyer(e.buyer, buyer)) ?? mine.find((e) => !e.buyer) ?? mine.find((e) => e.sourceKey?.startsWith("deal|"));
    const plan: SalePlan = {
      plate, buyer, agreedPrice: agreed, soldOn: dates[0] ?? null, financing, paid, status: statusOf(paid, agreed, list.some((p) => p.saleType.toLowerCase().includes("financ")) || !!financing, list.some((p) => p.stage === "financing")),
      action: "create", saleId: null, sourceKey: key, payments: list, arMissing: list.filter((p) => p.stage !== "financing" && p.stage !== "split" && !p.arNo).length,
    };
    if (known && !buyer) { plans.push({ ...plan, action: "update", saleId: known.id, buyer: known.buyer ?? "" }); continue; } // no name on the sheet row: the record keeps its buyer
    if (!buyer) { plans.push({ ...plan, action: "skip", reason: "no buyer written on the sheet row" }); continue; }
    if (known) plans.push({ ...plan, action: "update", saleId: known.id });
    else if (mine.length) plans.push({ ...plan, action: "update", saleId: mine[0].id, reason: `the sheet has another buyer than the record had (${mine[0].buyer ?? "?"}): the sheet wins` });
    else plans.push(plan);
  }
  return plans;
}

const KEEP = new Set(["Sold", "Not for sale", "For repair", "Sell as is", "Shipped to Cebu"]);
/**
 * The car's status that follows its sale on the sheet: a sale paid in full makes the car Sold; money in but a balance left makes an Onhand car Reserved.
 * Never moves a car that is already Sold, not for sale, for repair, as-is or in Cebu, and never goes backwards. Null: leave the car as it is.
 */
export function carStateFor(current: string | null, status: PayStatus): "Sold" | "Reserved" | null {
  if (current && KEEP.has(current)) return null;
  if (status === "paid" || status === "loan_released") return "Sold";
  if (status === "partial" && (!current || current === "Onhand")) return "Reserved";
  return null;
}

/** A sale counts for the car's status only while it is recent: a car sold last spring may be on the lot again. */
export const isRecentSale = (lastPaid: string | null, today: string, days = 45): boolean => !!lastPaid && Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastPaid}T00:00:00Z`) <= days * 86_400_000;

// ---------------- a sale across the months (migration 94) ----------------

/** One row of a monthly tab, as a whole (sheet_sale_rows). */
export interface SheetSaleRow {
  tab: string; row: number; plate: string; buyer: string; saleType: string; approval: string; agreedPrice: number | null;
  tradeIn: { value: number | null; car: string; date: string | null } | null; sheetBalance: number | null; state: RowState; remarks: string;
}
export interface SheetSale { latest: SheetSaleRow; rows: SheetSaleRow[] }

/** A row's place in time: its tab's month, then its row. */
export const rowOrder = (r: { tab: string; row: number }) => Number((salesTabInfo(r.tab)?.month ?? "0000-00").replace("-", "")) * 10_000 + r.row;

/**
 * The sales the rows of the passbook tell. A sale not finished in its month (yellow) is written again in a later month's tab with its earlier payments, so the
 * rows of one sale are chained: same plate and same buyer, or (March to September have no buyer column) an earlier row without a buyer that was carried on, or
 * has the same price, and was not cancelled. The latest row of a chain is the whole sale.
 */
export function chainSales(rows: SheetSaleRow[]): SheetSale[] {
  const sales: SheetSale[] = [];
  for (const r of [...rows].sort((a, b) => a.plate.localeCompare(b.plate) || rowOrder(a) - rowOrder(b))) {
    const mine = sales.filter((s) => s.latest.plate === r.plate);
    const same = r.buyer
      ? mine.find((s) => s.latest.buyer && sameBuyer(s.latest.buyer, r.buyer)) ?? mine.find((s) => !s.latest.buyer && s.latest.state !== "cancelled" && (s.latest.state === "carried" || (r.agreedPrice !== null && s.latest.agreedPrice === r.agreedPrice)))
      : mine.find((s) => !s.latest.buyer && s.latest.state === "carried" && s.latest.agreedPrice === r.agreedPrice);
    if (same) { same.rows.push(r); same.latest = r; } else sales.push({ latest: r, rows: [r] });
  }
  return sales;
}

export interface SheetSalePlan extends Omit<SalePlan, "action"> {
  /** cancel: the sheet marks this sale as not happening (red row, or a remark that says so) */
  action: "create" | "update" | "skip" | "cancel";
  sheetBalance: number | null; sheetRow: string; sheetState: RowState; tradeIn: SheetSaleRow["tradeIn"];
}

/**
 * The sale record for one sale of the sheet, from its latest row: what came in (the payments of that row and its trade-in, not the split), and the status the
 * sheet gives (a green row is done; otherwise the row's own BALANCE says paid or not, and only without it is the status counted). `claimed`: records another sale
 * of the same car already took in this run (the newest sale picks first).
 */
/** The Sell sheet's latest Sold-tab row for this sale (the AR bot writes it): FULLY PAID there means the buyer's part is done, even while a lender still pays out. */
export interface SoldFact { status: string; firm: string }

export function planSheetSale(sale: SheetSale, pays: SalePayment[], existing: ExistingSale[], claimed: Set<string> = new Set(), newest = true, sold: SoldFact | null = null): SheetSalePlan {
  const r = sale.latest, plate = r.plate, buyer = r.buyer.trim().toUpperCase();
  const dates = pays.map((p) => p.date).filter((d): d is string => !!d).sort();
  const trade = r.tradeIn?.value ?? 0;
  const paid = Math.round((moneyIn(pays) + trade) * 100) / 100;
  const payout = pays.find((p) => p.stage === "financing")?.bank?.toUpperCase() || null;
  const financed = /FINANC/.test(r.saleType) || !!r.approval || !!payout || !!sold?.firm;
  // the lender: the bank of its payout, else the firm the Sold tab names, else just "financed" (a financed sale waiting for its payout is not late)
  const financing = payout || sold?.firm.trim().toUpperCase() || (financed ? "FINANCING" : null), lenderPaid = !!payout;
  const settled = financed && lenderPaid ? "loan_released" : "paid";
  const counted: PayStatus = r.state === "done" ? settled : r.sheetBalance !== null ? (r.sheetBalance <= 0.5 ? settled : paid > 0 ? "partial" : "unpaid") : statusOf(paid, r.agreedPrice, financed, lenderPaid);
  // the Sold tab's FULLY PAID wins over the passbook's open balance (the rest is the lender's, or in lieu): the two sheets never undo each other
  const status: PayStatus = /FULLY\s*PAID/i.test(sold?.status ?? "") && (counted === "partial" || counted === "unpaid") ? "paid" : counted;
  const key = saleKey(r.tab, plate);
  const mine = existing.filter((e) => e.plate === plate && e.stage !== "cancelled" && !claimed.has(e.id));
  const known = mine.find((e) => sale.rows.some((x) => e.sourceKey === saleKey(x.tab, plate))) ?? (buyer ? mine.find((e) => sameBuyer(e.buyer, buyer)) : undefined) ?? (newest ? mine.find((e) => !e.buyer) ?? mine.find((e) => e.sourceKey?.startsWith("deal|")) : undefined);
  const plan: SheetSalePlan = {
    plate, buyer, agreedPrice: r.agreedPrice, soldOn: dates[0] ?? null, financing, paid, status, action: "create", saleId: null, sourceKey: key, payments: pays,
    arMissing: pays.filter((p) => p.stage !== "financing" && p.stage !== "split" && !p.arNo).length,
    sheetBalance: r.sheetBalance, sheetRow: `${r.tab} row ${r.row}`, sheetState: r.state, tradeIn: r.tradeIn,
  };
  // a red row, or the Sold tab's CANCELLED for this buyer (NEZ6982: the buyer traded the car back in for another one, while the passbook row still reads paid)
  if (r.state === "cancelled" || /CANCEL/i.test(sold?.status ?? "")) {
    const target = buyer ? mine.find((e) => sameBuyer(e.buyer, buyer)) : undefined;
    if (!target) return { ...plan, action: "skip", reason: "cancelled on the sheet, and Gold Aces has no open record of this buyer's sale" };
    if (target.handedOff || (target.stage && target.stage !== "in_process")) return { ...plan, action: "skip", saleId: target.id, reason: "cancelled on the sheet, but the papers already moved: a person checks it" };
    return { ...plan, action: "cancel", saleId: target.id };
  }
  if (known && !buyer) return { ...plan, action: "update", saleId: known.id, buyer: known.buyer ?? "" }; // no name on the sheet row: the record keeps its buyer
  if (!buyer) return { ...plan, action: "skip", reason: "no buyer written on the sheet row" };
  // Gold Aces already cancelled this sale (the record of this row or of this buyer): the passbook row alone never brings it back, nor makes it twice
  const gone = existing.find((e) => e.plate === plate && e.stage === "cancelled" && (sale.rows.some((x) => e.sourceKey === saleKey(x.tab, plate)) || sameBuyer(e.buyer, buyer)));
  if (!known && gone) return { ...plan, action: "skip", saleId: gone.id, reason: "Gold Aces has this sale cancelled while the passbook row still shows it: a person checks the sheets" };
  if (known) return { ...plan, action: "update", saleId: known.id };
  if (newest && mine.length) return { ...plan, action: "update", saleId: mine[0].id, reason: `the sheet has another buyer than the record had (${mine[0].buyer ?? "?"}): the sheet wins` };
  return plan;
}
