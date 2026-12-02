import { cellProblems, findColumn, isPlainMoney, parseMoney, parseSheetDate, rawRow } from "@/lib/dashboard/parse";
import { normalizePlate } from "@/lib/rules/plate";

// Reading the 2026 Sales Passbook Monitoring sheet: the deposit-slip tabs of each bank account (one per month) and the monthly sales tabs (the payments of each sale, with the bank,
// the date, the amount and the AR number). Staff type these by hand, so everything here is forgiving and never throws. Pure.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthNo = (word: string) => MONTHS.indexOf(word.trim().slice(0, 3).toLowerCase()) + 1;
const clean = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim();
const num = (v: string | undefined) => { const n = parseMoney(clean(v)); return n === null || n === 0 ? null : n; };
const key = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;
export const plateOf = (v: string | undefined) => normalizePlate(v);

// ---------------- the bank tabs ----------------

export const MODES = ["Cash deposit", "Credit memo", "Debit memo", "Remittance", "Online transfer", "Fund transfer", "Check", "Other"] as const;
export type Mode = (typeof MODES)[number];

/** How the money moved, from the code staff write in the TC or CHECK NO. column ("CSHD", "DEPN", "CM", "DM", "REM", "ONLINE BT", a check number) and the particulars. */
export function modeOf(tc: string, ref: string, particulars: string): Mode {
  const code = clean(tc || ref).toUpperCase();
  if (/^(CSHD|DEPN|CASH)/.test(code) || /\bCASH DEP/.test(code)) return "Cash deposit";
  if (code === "CM") return "Credit memo";
  if (code === "DM") return "Debit memo";
  if (/^REM/.test(code)) return "Remittance";
  if (/ONLINE|IBFT|INSTAPAY|PESONET|GCASH|\bBT\b/.test(code)) return "Online transfer";
  if (/^0{3,}\d+$/.test(code) || /^(FT\b|FUND TRANSFER)/i.test(clean(particulars))) return "Fund transfer";
  if (/^\d{4,8}$/.test(code)) return "Check";
  return "Other";
}

export interface BankTabInfo { account: string; month: string | null }
/** "BDO DEPOSIT MONITORING - 3321 (NOV2026)" → BDO 3321, 2026-11; "SBTC ... - 5411 (SEPT2026)" and "SECURITY BANK ... - 5411" → Security Bank 5411. Null when it is not a bank tab. */
export function bankTabInfo(name: string): BankTabInfo | null {
  if (!/DEPOSIT\s+MONITORING/i.test(name)) return null;
  const acct = /(\d{4})\s*\(/.exec(name);
  const bank = /\bBDO\b/i.test(name) ? "BDO" : /SBTC|SECURITY\s*BANK/i.test(name) ? "Security Bank" : null;
  if (!acct || !bank) return null;
  const m = /\(([A-Za-z]{3,5})\s*(\d{4})\)/.exec(name);
  return { account: `${bank} ${acct[1]}`, month: m && monthNo(m[1]) ? key(Number(m[2]), monthNo(m[1])) : null };
}

export interface BankLine {
  account: string; tab: string; row: number;
  /** null when the row has money but no date that can be read: see problems */
  date: string | null;
  tc: string; ref: string; particulars: string; plate: string;
  debit: number | null; credit: number | null; balance: number | null; remarks: string; type: string; mode: Mode; note: string;
  /** every filled cell of the row, under its header, as the sheet had it */
  raw: Record<string, string>;
  /** what could not be read for sure: the row is kept, these say what to check */
  problems: string[];
}

/**
 * Where each column of a deposit tab is, found by its header. The tabs changed over the year: January and February have YEAR MODEL / MAKE / MODEL DESCRIPTION
 * instead of PARTICULARS (and no TRANSACTION TYPE), March has both the car columns and a TRANSACTION TYPE, April on has PARTICULARS. The unlabelled column after the
 * last one holds the team's notes. When no header is found, the April-on places are used.
 */
export function bankColumns(rows: string[][]) {
  const hi = rows.slice(0, 5).findIndex((r) => r.some((c) => /debit/i.test(c)) && r.some((c) => /credit/i.test(c)));
  const h = (hi >= 0 ? rows[hi] : []).map(clean);
  const at = (fallback: number, ...names: (string | RegExp)[]) => (hi >= 0 ? findColumn(h, ...names) : fallback);
  const particulars = at(3, "particulars");
  const car = [at(-1, "year model"), at(-1, "make"), at(-1, /^model/i)].filter((i) => i >= 0);
  const type = at(9, "transaction type"), remarks = at(8, "remarks");
  const after = Math.max(type, remarks) + 1;
  return {
    hi, header: h, tc: at(1, "tc"), ref: at(2, /check\s*no/i), particulars: particulars >= 0 ? [particulars] : car, plate: at(4, /plate/i), debit: at(5, /debit/i), credit: at(6, /credit/i),
    balance: at(7, "balance"), remarks, type, note: hi < 0 ? 10 : h[after] ? -1 : after,
  };
}

/**
 * The lines of one deposit tab. A line is a row with money in or out. A line with no date that can be read is kept and says so; the title, the opening and the
 * closing balance (a balance and no money in or out) are not lines.
 */
export function parseBankTab(rows: string[][], tab: string): BankLine[] {
  const info = bankTabInfo(tab);
  if (!info) return [];
  const year = Number(info.month?.slice(0, 4)) || new Date().getFullYear();
  const col = bankColumns(rows);
  const out: BankLine[] = [];
  rows.forEach((r, i) => {
    if (i <= col.hi) return;
    const c = (j: number) => (j >= 0 ? clean(r[j]) : "");
    const date = parseSheetDate(c(0), year);
    const debit = num(r[col.debit]), credit = num(r[col.credit]);
    const moneyText = c(col.debit) || c(col.credit);
    if (debit === null && credit === null && !(date && moneyText)) return; // no money in or out: a balance line, or the title
    const tc = c(col.tc), ref = c(col.ref), particulars = col.particulars.map(c).filter(Boolean).join(" "), remarks = c(col.remarks);
    const type = c(col.type).toUpperCase() || (/PROCESSING FEE/i.test(remarks) ? "PROCESSING FEE" : "UNLABELLED");
    const balance = parseMoney(c(col.balance));
    const problems = [
      ...(date ? [] : [c(0) ? `date not understood: "${c(0)}"` : "no date"]),
      ...cellProblems([{ label: "out (debit)", text: c(col.debit), value: debit ?? (/^[₱php\s0.,-]*$/i.test(c(col.debit)) ? 0 : null), money: true }, { label: "in (credit)", text: c(col.credit), value: credit ?? (/^[₱php\s0.,-]*$/i.test(c(col.credit)) ? 0 : null), money: true }, { label: "balance", text: c(col.balance), value: balance, money: true }]),
    ];
    out.push({ account: info.account, tab, row: i + 1, date, tc, ref, particulars, plate: plateOf(r[col.plate]), debit, credit, balance, remarks, type, mode: modeOf(tc, ref, particulars), note: c(col.note), raw: rawRow(col.header, r), problems });
  });
  return out;
}

// ---------------- the sales tabs ----------------

export type Stage = "reservation" | "additional" | "full" | "financing" | "split";
export const STAGE_LABEL: Record<Stage, string> = { reservation: "Reservation", additional: "Additional payment", full: "Full payment", financing: "Financing payout", split: "Split" };

export interface SalesTabInfo { month: string }
/** "SALES MONITORING NOVEMBER 2026", "BDO SALES MONITORING JULY 2026" → 2026-11 / 2026-07. Null for any other tab. */
export function salesTabInfo(name: string): SalesTabInfo | null {
  const m = /SALES\s+MONITORING\s+([A-Za-z]+)\s+(\d{4})/i.exec(name);
  return m && monthNo(m[1]) ? { month: key(Number(m[2]), monthNo(m[1])) } : null;
}

export interface SalePayment {
  tab: string; row: number; stage: Stage; buyer: string; plate: string; saleType: string; agreedPrice: number | null; bank: string; date: string | null; amount: number; arNo: string;
  /** every filled cell of the row, under its header, as the sheet had it */
  raw: Record<string, string>;
  /** what could not be read for sure (an amount, a date): the payment is kept, these say what to check */
  problems: string[];
}

/** The October-on places, used when a tab's header cannot be read. */
const STAGES: { stage: Stage; bank: number; date: number; amount: number; ar: number | null }[] = [
  { stage: "reservation", bank: 12, date: 13, amount: 14, ar: 15 },
  { stage: "additional", bank: 16, date: 17, amount: 18, ar: 19 },
  { stage: "full", bank: 20, date: 21, amount: 22, ar: 23 },
  { stage: "financing", bank: 24, date: 25, amount: 26, ar: null },
  { stage: "split", bank: 32, date: 33, amount: 34, ar: null },
];

/** The bank as staff write it ("BDO", "SECURITY BANK", "SB", "BPI"...), tidied so the same bank is one word. */
export function bankName(v: string | undefined): string {
  const t = clean(v).toUpperCase();
  if (!t) return "";
  if (/^(SB|SBTC|SECURITY\s*BANK)$/.test(t)) return "SECURITY BANK";
  return t;
}

type StageCols = { stage: Stage; bank: number; date: number; amount: number; ar: number | null };
/** The trade-in columns (a car the buyer gave as part of the price): its date, year, model, plate and value. -1 when the tab has none. */
export interface TradeCols { date: number; year: number; model: number; plate: number; price: number }

export interface SalesColumns {
  hi: number; header: string[]; buyer: number; plate: number; agreed: number; type: number;
  /** SPLIT (October on) or STATUS (before): OK when the split was done, NOT YET */
  split: number;
  /** FINANCING (APPROVED?): APPROVED, PENDING, NOT APPROVED */
  approval: number;
  trade: TradeCols;
  /** the tab's own BALANCE (price less what came in and the trade-in) and REMARKS */
  balance: number; remarks: number;
  stages: StageCols[];
}

/**
 * Where each column of a monthly sales tab is, found by walking its header from left to right. The tabs changed over the year: March to July have no banks,
 * no buyer and no AR numbers (RESERVATION DATE, AMOUNT, ..., FINANCING, PAYMENT DATE, DATE, SPLIT AMOUNT); August and September add the banks; October on add the
 * buyer, the type, the AR numbers and, in front, a SPLIT status column (OK / NOT YET; its title TRANSACTION DETAILS sits on the row above). The columns before the
 * plate describe the sale, never a payment (that SPLIT column stopped every October-on row from being read, 1 Dec 2026). A BANK or DATE that comes after a payment's
 * own belongs to the next payment; YM / MODEL / PLATE# / PRICE after the financing are the trade-in.
 */
export function salesColumns(rows: string[][]): SalesColumns {
  const hi = rows.slice(0, 5).findIndex((r) => r.some((c) => /plate/i.test(c)) && r.some((c) => /amount/i.test(c)));
  const none: TradeCols = { date: -1, year: -1, model: -1, plate: -1, price: -1 };
  if (hi < 0) return { hi: rows.slice(0, 5).findIndex((r) => r.some((c) => /plate/i.test(c))), header: rows[0]?.map(clean) ?? [], buyer: 5, plate: 10, agreed: 11, type: 2, split: 1, approval: 3, trade: { date: 27, year: 28, model: 29, plate: 30, price: 31 }, balance: 35, remarks: 36, stages: STAGES };
  const h = rows[hi].map(clean);
  const cols = { buyer: -1, plate: -1, agreed: -1, type: -1, split: -1, approval: -1, balance: -1, remarks: -1 };
  const trade = { ...none };
  const found = new Map<Stage, StageCols>();
  let cur: Stage | "tradein" | null = null, pendingDate = -1, pendingBank = -1;
  h.forEach((cell, i) => {
    const t = cell.toUpperCase();
    if (!t) return;
    if (/BALANCE/.test(t)) { cols.balance = i; return; } // the last one is the tab's balance
    if (/REMARKS/.test(t)) { if (cols.remarks < 0) cols.remarks = i; return; }
    if (cols.plate < 0) { // the sale and the car: never a payment
      if (/APPROV/.test(t)) { if (/FINANCING/.test(t) && cols.approval < 0) cols.approval = i; }
      else if (/BUYER/.test(t)) cols.buyer = i;
      else if (/^PLATE/.test(t)) cols.plate = i;
      else if (/AGREED/.test(t)) cols.agreed = i;
      else if (t === "TYPE") cols.type = i;
      else if (/(^|\s)(SPLIT|STATUS)$/.test(t) && cols.split < 0) cols.split = i;
      return;
    }
    const word: Stage | "tradein" | null = /RESERVATION/.test(t) ? "reservation" : /ADDITIONAL/.test(t) ? "additional" : /FULL PAYMENT/.test(t) ? "full" : /FINANCING/.test(t) ? "financing" : /SPLIT/.test(t) ? "split" : /TRADE\s*IN/.test(t) ? "tradein" : null;
    if (word && word !== cur) {
      cur = word;
      if (cur === "tradein") { if (trade.date < 0 && /DATE/.test(t)) trade.date = i; else if (trade.date < 0) trade.date = pendingDate; pendingDate = -1; return; }
      if (!found.has(cur)) found.set(cur, { stage: cur, bank: pendingBank, date: pendingDate, amount: -1, ar: null });
      pendingDate = -1; pendingBank = -1;
    }
    if (cur === null) { // after the plate, before the first payment
      if (/AGREED/.test(t)) cols.agreed = i;
      else if (t === "TYPE") cols.type = i;
      else if (/BANK/.test(t)) pendingBank = i;
      else if (/DATE/.test(t)) pendingDate = i;
      return;
    }
    if (cur !== "tradein" && found.get(cur)!.amount >= 0 && /^(YM|YRM|YR MODEL|YEAR MODEL)$/.test(t)) { cur = "tradein"; if (trade.date < 0) trade.date = pendingDate; pendingDate = -1; }
    if (cur === "tradein") {
      if (/^(YM|YRM|YR MODEL|YEAR MODEL)$/.test(t)) trade.year = i;
      else if (/^MODEL/.test(t)) trade.model = i;
      else if (/^PLATE/.test(t)) trade.plate = i;
      else if (/PRICE|VALUE|AMOUNT/.test(t)) trade.price = i;
      else if (/BANK/.test(t)) pendingBank = i;
      else if (/DATE/.test(t)) { if (trade.date < 0) trade.date = i; else pendingDate = i; }
      return;
    }
    const s = found.get(cur)!;
    if (/AR\s*NO/.test(t)) s.ar = i;
    else if (/BANK/.test(t)) { if (s.bank < 0 && s.amount < 0) s.bank = i; else pendingBank = i; } // a second BANK is the next payment's
    else if (/DATE/.test(t)) { if (s.date < 0) s.date = i; else pendingDate = i; } // a second DATE is the next payment's
    else if (/AMOUNT/.test(t) || (cur === "financing" && t === "FINANCING")) { if (s.amount < 0) s.amount = i; }
  });
  return { hi, header: h, ...cols, trade, stages: [...found.values()].filter((s) => s.amount >= 0) };
}

/**
 * The payments of every sale of one monthly tab: one entry for each stage that has an amount. A row counts when it has a plate or a buyer; an amount that cannot be
 * read is kept as 0 with a problem, so it is not lost. Rows of totals (no plate, no buyer) and amounts of ₱0.00 are not payments.
 */
export function parseSalesTab(rows: string[][], tab: string): SalePayment[] {
  const info = salesTabInfo(tab);
  const year = Number(info?.month.slice(0, 4)) || new Date().getFullYear();
  const col = salesColumns(rows);
  const out: SalePayment[] = [];
  rows.forEach((r, i) => {
    if (i <= Math.max(col.hi, 0)) return; // the header
    const c = (j: number | null) => (j !== null && j >= 0 ? clean(r[j]) : "");
    const buyer = c(col.buyer).toUpperCase(), plate = plateOf(c(col.plate));
    if (!buyer && !(plate.length >= 5 && /\d/.test(plate))) return;
    const saleType = c(col.type).toUpperCase(), agreedPrice = parseMoney(c(col.agreed));
    const rowProblems = cellProblems([{ label: "agreed price", text: c(col.agreed), value: agreedPrice, money: true }]);
    const raw = rawRow(col.header, r);
    for (const s of col.stages) {
      const text = c(s.amount), amount = num(r[s.amount]);
      if (!text || (amount === null && /^[₱php\s0.,-]*$/i.test(text)) || (amount !== null && amount <= 0)) continue; // nothing paid at this stage
      const date = parseSheetDate(c(s.date), year);
      const label = STAGE_LABEL[s.stage].toLowerCase();
      const problems = [...rowProblems, ...(amount === null ? [`${label} amount not understood: "${text}"`] : isPlainMoney(text) ? [] : [`${label} amount read as ${amount} from "${text}"`]),
        ...(date ? [] : [c(s.date) ? `${STAGE_LABEL[s.stage].toLowerCase()} date not understood: "${c(s.date)}"` : `${STAGE_LABEL[s.stage].toLowerCase()} has no date`])];
      out.push({ tab, row: i + 1, stage: s.stage, buyer, plate, saleType, agreedPrice, bank: bankName(c(s.bank)), date, amount: amount ?? 0, arNo: c(s.ar), raw, problems });
    }
  });
  return out;
}

// ---------------- each sale row as a whole ----------------

/**
 * What staff mean by a row's fill (read from the tabs and their remarks, 2 Dec 2026):
 *   red       the sale did not happen (CANCELLED, BACK ON SALE, CHANGE UNIT)
 *   yellow    not finished that month: the sale goes on in a later month's tab, which writes its earlier payments again
 *   orange    paid, something still to check (not yet in the deposit tab, in lieu, split pending)
 *   green     done
 *   no fill   still going (the newest rows)
 * A remark that says the sale was cancelled counts even without the red.
 */
export type RowState = "cancelled" | "carried" | "verify" | "done" | "open";

export function stateOfFill(hex: string | null | undefined): RowState | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(clean(hex ?? ""));
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16));
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 15) return null; // white or grey
  const hue = max === r ? (60 * ((g - b) / (max - min)) + 360) % 360 : max === g ? 60 * (2 + (b - r) / (max - min)) : 60 * (4 + (r - g) / (max - min));
  if (hue < 15 || hue >= 330) return "cancelled";
  if (hue < 40) return "verify";
  if (hue < 70) return "carried";
  if (hue < 170) return "done";
  return null; // blue, purple: no meaning known
}

const CANCELLED = /\bCANCEL|\bBACK ON SALE\b|\bCHANGE(D)? (OF )?UNIT\b/i;
export const rowState = (fill: string | null | undefined, remarks: string): RowState => (CANCELLED.test(remarks) ? "cancelled" : stateOfFill(fill) ?? "open");

export interface SaleRow {
  tab: string; row: number; plate: string; buyer: string; saleType: string;
  /** OK / NOT YET as written */
  splitStatus: string; approval: string; agreedPrice: number | null;
  tradeIn: { value: number | null; car: string; date: string | null } | null;
  /** the tab's own BALANCE column, as typed; null when empty */
  sheetBalance: number | null;
  remarks: string; fill: string; state: RowState;
  raw: Record<string, string>; problems: string[];
}

/** Every sale row of one monthly tab (a row with a plate or a buyer), with what the row as a whole says. `fills` is each row's fill from the bridge (may be empty). */
export function parseSaleRows(rows: string[][], tab: string, fills: string[] = []): SaleRow[] {
  const info = salesTabInfo(tab);
  const year = Number(info?.month.slice(0, 4)) || new Date().getFullYear();
  const col = salesColumns(rows);
  const out: SaleRow[] = [];
  rows.forEach((r, i) => {
    if (i <= Math.max(col.hi, 0)) return;
    const c = (j: number) => (j >= 0 ? clean(r[j]) : "");
    const buyer = c(col.buyer).toUpperCase(), plate = plateOf(c(col.plate));
    if (!buyer && !(plate.length >= 5 && /\d/.test(plate))) return;
    const tradeText = c(col.trade.price), tradeValue = parseMoney(tradeText);
    const car = [c(col.trade.year), c(col.trade.model), c(col.trade.plate)].filter(Boolean).join(" ");
    const balText = c(col.balance), sheetBalance = balText ? parseMoney(balText) : null;
    const remarks = c(col.remarks), fill = clean(fills[i]).toLowerCase();
    const problems = [
      ...(tradeText && tradeValue === null ? [`trade-in value not understood: "${tradeText}"`] : []),
      ...(car && !tradeText ? ["a trade-in car without a value"] : []),
      ...(balText && sheetBalance === null ? [`balance not understood: "${balText}"`] : []),
    ];
    out.push({
      tab, row: i + 1, plate, buyer, saleType: c(col.type).toUpperCase(), splitStatus: c(col.split).toUpperCase(), approval: c(col.approval).toUpperCase(), agreedPrice: parseMoney(c(col.agreed)),
      tradeIn: tradeValue || car ? { value: tradeValue && tradeValue > 0 ? tradeValue : null, car, date: parseSheetDate(c(col.trade.date), year) } : null,
      sheetBalance, remarks, fill: fill === "#ffffff" ? "" : fill, state: rowState(fill, remarks), raw: rawRow(col.header, r), problems,
    });
  });
  return out;
}

// ---------------- the in-lieu-of-docs tab ----------------

/** "IN LIEU OF DOCS" only: its backup copy and the payment and split logs are not it. */
export const isInLieuTab = (name: string) => /^\s*IN\s+LIEU\s+OF\s+DOCS\s*$/i.test(name);

export interface InLieu {
  tab: string; row: number; status: string; releasedOn: string | null; buyer: string; plate: string;
  /** Amount In Lieu: the part of the price paid once the documents are transferred */
  amount: number;
  /** Actual Amount Paid */
  paid: number;
  notes: string; raw: Record<string, string>; problems: string[];
}

/** The rows of the IN LIEU OF DOCS tab, columns found by header. A row counts when it has a plate and an amount in lieu; the summary beside the table is not read. */
export function parseInLieuTab(rows: string[][], tab: string): InLieu[] {
  const hi = rows.slice(0, 5).findIndex((r) => r.some((c) => /plate/i.test(c)) && r.some((c) => /in\s*lieu/i.test(c)));
  const h = (hi >= 0 ? rows[hi] : rows[0] ?? []).map(clean);
  const at = (fallback: number, ...names: (string | RegExp)[]) => (hi >= 0 ? findColumn(h, ...names) : fallback);
  const col = { status: at(0, /^status/i), released: at(1, /date\s*released/i), buyer: at(3, /buyer/i), plate: at(5, /plate/i), amount: at(7, /amount\s*in\s*lieu/i), paid: at(8, /amount\s*paid/i), notes: at(12, /^notes/i) };
  const out: InLieu[] = [];
  rows.forEach((r, i) => {
    if (i <= Math.max(hi, 0)) return;
    const c = (j: number) => (j >= 0 ? clean(r[j]) : "");
    const plate = plateOf(c(col.plate)), amountText = c(col.amount), amount = parseMoney(amountText);
    if (!plate || !amount || amount <= 0) return;
    const paid = parseMoney(c(col.paid)) ?? 0;
    const releasedOn = parseSheetDate(c(col.released), new Date().getFullYear());
    const problems = [...(isPlainMoney(amountText) ? [] : [`amount in lieu read as ${amount} from "${amountText}"`]), ...(c(col.released) && !releasedOn ? [`date released not understood: "${c(col.released)}"`] : [])];
    out.push({ tab, row: i + 1, status: c(col.status), releasedOn, buyer: c(col.buyer).toUpperCase(), plate, amount, paid: Math.max(0, paid), notes: c(col.notes), raw: rawRow(h, r.slice(0, h.length)), problems });
  });
  return out;
}
