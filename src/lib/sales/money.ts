import { daysBetween } from "@/lib/dates";
import { sameBuyerLoose, typoSameBuyer } from "./sold-follow";
import { dealStatusKey, type DealStatusKey, type NotifyDeal } from "@/lib/deal/status";

// A sale of the sheet (car_sales and its car_sale_payments) told as what Transactions and Reminders show: the price, what came in, the balance,
// when the balance is due, and whether a lender still owes us. The sheet has no due date, so it is the first payment plus the allowed days. Pure.

export interface SalePay { stage: string; amount: number; paidOn: string | null; bank: string | null; arNo: string | null }
export interface SaleInput { id: string; plate: string; carText: string | null; buyer: string | null; sales: string | null; financing: string | null; agreedPrice: number | null; soldOn: string | null; stage: string | null; payments: SalePay[]; /** what the sheets say about the payment ("paid": fully paid in the Sell sheet's Sold tab), set by the imports */ paymentStatus?: string | null;
  /** the passbook's IN LIEU OF DOCS row of this sale: the part paid once the documents are transferred, never a balance to chase */
  inLieu?: { amount: number; paid: number; status: string } | null;
  /** the passbook's latest row of this sale (migration 94): its own BALANCE, and what its fill says (done, cancelled, carried...) */
  sheetBalance?: number | null; sheetState?: string | null }

const cents = (n: number) => Math.round(n * 100);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface SaleMoney {
  id: string; plate: string; buyer: string; carName: string; sales: string; financed: boolean; lender: string | null;
  /** all in centavos */
  price: number; received: number; balance: number; loan: number;
  /** in lieu of docs (IN LIEU OF DOCS tab): the amount, what of it is still to be paid, and the sheet's status; 0 and "" when the sale has none */
  lieu: number; lieuOpen: number; lieuStatus: string;
  firstPaid: string | null; dueDate: string | null; loanReleased: boolean; cancelled: boolean; arNos: string[]; paymentCount: number;
}

export function saleMoney(s: SaleInput, balanceDays: number): SaleMoney {
  const dates = s.payments.map((p) => p.paidOn).filter((d): d is string => !!d).sort();
  const firstPaid = dates[0] ?? s.soldOn ?? null;
  const payout = s.payments.filter((p) => p.stage === "financing");
  const financed = !!s.financing || payout.length > 0;
  // a split is Gold Aces passing the money on to KMA, not money in; a trade-in is part of what the buyer paid
  const received = cents(s.payments.filter((p) => p.stage !== "split").reduce((n, p) => n + p.amount, 0));
  const price = s.agreedPrice !== null ? cents(s.agreedPrice) : 0;
  // a sale the sheets call fully paid (the Sold tab of Gold Aces Consolidated, where the AR bot writes the last payment) has nothing left, even when the
  // passbook holds only the reservation; a sale without a price on the sheet has no balance to chase
  const paidInFull = s.paymentStatus === "paid" || s.paymentStatus === "loan_released" || s.sheetState === "done";
  // the in-lieu part is followed on its own tab (paid once the documents are transferred), so it is never part of the balance, paid or not
  const lieu = s.inLieu ? cents(s.inLieu.amount) : 0, lieuOpen = s.inLieu ? Math.max(0, lieu - cents(s.inLieu.paid)) : 0;
  // the passbook's own BALANCE wins over Gold Aces' sum (it knows the trade-ins, refunds and corrections); without it, the price less what came in
  const owed = s.sheetBalance !== null && s.sheetBalance !== undefined ? cents(s.sheetBalance) : price > 0 ? price - received : 0;
  const balance = !paidInFull ? Math.max(0, owed - lieu) : 0;
  return {
    id: s.id, plate: s.plate, buyer: s.buyer ?? "", carName: s.carText ?? s.plate, sales: s.sales ?? "", financed, lender: s.financing, price, received, balance, lieu, lieuOpen, lieuStatus: s.inLieu?.status ?? "",
    loan: cents(payout.reduce((n, p) => n + p.amount, 0)), firstPaid,
    // a financed sale whose lender has not paid out yet is waiting for the lender, not late: its balance has no due date
    dueDate: balance > 0 && firstPaid && !(financed && payout.length === 0) ? addDays(firstPaid, balanceDays) : null,
    loanReleased: payout.length > 0, cancelled: s.stage === "cancelled" || s.sheetState === "cancelled",
    arNos: [...new Set(s.payments.map((p) => p.arNo).filter((a): a is string => !!a))], paymentCount: s.payments.filter((p) => p.stage !== "split" && p.stage !== "trade_in").length,
  };
}

export const saleStatus = (m: SaleMoney, today: string): DealStatusKey =>
  dealStatusKey({ status: m.cancelled ? "cancelled" : "open", balance: m.balance, due_date: m.dueDate, sale_type: m.financed ? "financing" : "cash", loan_status: m.loanReleased ? "released" : m.financed ? "waiting" : "none" }, today);

/** The shape the reminder rules (status.ts) read. The id is the plate, so a reminder opens the car. */
export function notifyDealOf(m: SaleMoney): NotifyDeal {
  return {
    id: m.plate, status: m.cancelled ? "cancelled" : "open", balance: m.balance, due_date: m.dueDate, sale_type: m.financed ? "financing" : "cash",
    loan_status: m.loanReleased ? "released" : m.financed ? "waiting" : "none", buyer_name: m.buyer || "No buyer", institution: m.lender, loan_amount: m.loan / 100, lieu_amount: m.lieuOpen / 100, lieu_until: null,
    loan_since: m.firstPaid, created_by: "", unit_name: m.carName,
  };
}

export const daysLate = (m: SaleMoney, today: string): number => (m.dueDate ? Math.max(0, daysBetween(m.dueDate, today)) : 0);

export type LieuRow = { plate_no: string; buyer: string; amount: number | string; paid: number | string; status: string };

/** The IN LIEU OF DOCS row of a sale: same plate and same buyer (WOB609 was sold twice, each with its own); a row without a buyer only when the plate has one sale. */
export function inLieuOf(sale: { plate: string; buyer: string | null }, rows: LieuRow[], salesOfPlate: number): SaleInput["inLieu"] {
  const same = rows.filter((r) => r.plate_no === sale.plate);
  // "RODRIGO CUA JR. (AR: PAOLO CUA)": either name is the buyer
  const names = (b: string) => [b.replace(/\(.*?\)/g, " ").trim(), ...[...b.matchAll(/\((?:AR:)?\s*([^)]+)\)/gi)].map((m) => m[1].trim())].filter(Boolean);
  const hit = same.find((r) => r.buyer && sale.buyer && names(r.buyer).some((n) => sameBuyerLoose(n, sale.buyer) || typoSameBuyer(n, sale.buyer)))
    ?? (salesOfPlate === 1 && same.length === 1 && (!same[0].buyer || !sale.buyer) ? same[0] : undefined);
  return hit ? { amount: Number(hit.amount), paid: Number(hit.paid), status: hit.status } : null;
}
