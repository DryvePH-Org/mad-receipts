import { describe, expect, it } from "vitest";
import { carStateFor, chainSales, isRecentSale, planSales, planSheetSale, saleKey, statusOf, type ExistingSale, type SheetSaleRow } from "@/lib/payments/sales-plan";
import type { SalePayment } from "@/lib/payments/parse";

const T = "SALES MONITORING NOVEMBER 2026";
const pay = (o: Partial<SalePayment>): SalePayment => ({ tab: T, row: 3, stage: "reservation", buyer: "Juan Dela Cruz", plate: "NKH7462", saleType: "Cash", agreedPrice: 610000, bank: "BDO", date: "2026-11-02", amount: 20000, arNo: "1078", raw: {}, problems: [], ...o });

describe("sale records from the sales tab", () => {
  const pays = [pay({}), pay({ stage: "full", amount: 590000, arNo: "2545", date: "2026-11-09" }), pay({ stage: "split", amount: 610000, arNo: "", date: "2026-11-09" })];
  it("makes one new sale for a car with no record, with the total paid (the split is money passed on to KMA, not paid)", () => {
    const [p] = planSales(pays, []);
    expect(p).toMatchObject({ action: "create", plate: "NKH7462", buyer: "JUAN DELA CRUZ", agreedPrice: 610000, soldOn: "2026-11-02", paid: 610000, status: "paid", sourceKey: saleKey(T, "NKH7462") });
    expect(p.arMissing).toBe(0); // the split has no AR by nature
  });
  it("updates the record with the same buyer, whatever the order of the name", () => {
    const ex: ExistingSale[] = [{ id: "s1", plate: "NKH7462", buyer: "DELA CRUZ, JUAN", sourceKey: "deal|d1|NKH7462", stage: "in_process" }];
    expect(planSales(pays, ex)[0]).toMatchObject({ action: "update", saleId: "s1" });
  });
  it("takes the record a typed deal made even when the sheet spells the name differently, and keeps the buyer when the sheet has none", () => {
    const ex: ExistingSale[] = [{ id: "s4", plate: "NKH7462", buyer: "APRIL JOY LILI", sourceKey: "deal|d9|NKH7462", stage: "in_process" }];
    expect(planSales([pay({ buyer: "APRIL JOY LIU" })], ex)[0]).toMatchObject({ action: "update", saleId: "s4", buyer: "APRIL JOY LIU" });
    expect(planSales([pay({ buyer: "" })], ex)[0]).toMatchObject({ action: "update", saleId: "s4", buyer: "APRIL JOY LILI" });
  });
  it("the sheet wins when another buyer is on the record, and the plan says so", () => {
    const ex: ExistingSale[] = [{ id: "s2", plate: "NKH7462", buyer: "MARIA SANTOS", sourceKey: null, stage: "delivered" }];
    const [p] = planSales(pays, ex);
    expect(p).toMatchObject({ action: "update", saleId: "s2", buyer: "JUAN DELA CRUZ" });
    expect(p.reason).toContain("MARIA SANTOS");
  });
  it("a cancelled old record does not hold the car", () => {
    const ex: ExistingSale[] = [{ id: "s3", plate: "NKH7462", buyer: "MARIA SANTOS", sourceKey: null, stage: "cancelled" }];
    expect(planSales(pays, ex)[0].action).toBe("create");
  });
  it("skips a row with no buyer, and counts payments with no AR", () => {
    expect(planSales([pay({ buyer: "" })], [])[0].action).toBe("skip");
    expect(planSales([pay({ arNo: "" })], [])[0].arMissing).toBe(1);
  });
  it("payment status: partly paid, paid, and the lender's payout", () => {
    expect(statusOf(0, 100, false, false)).toBe("unpaid");
    expect(statusOf(50, 100, false, false)).toBe("partial");
    expect(statusOf(100, 100, false, false)).toBe("paid");
    expect(statusOf(100, 100, true, false)).toBe("paid");
    expect(statusOf(100, 100, true, true)).toBe("loan_released");
  });
  it("the car's status follows the sale, only forwards, and never touches the others", () => {
    expect(carStateFor("Reserved", "paid")).toBe("Sold");
    expect(carStateFor("Onhand", "loan_released")).toBe("Sold");
    expect(carStateFor("Onhand", "partial")).toBe("Reserved");
    expect(carStateFor("Reserved", "partial")).toBeNull();
    expect(carStateFor("Onhand", "unpaid")).toBeNull();
    for (const s of ["Sold", "Not for sale", "For repair", "Sell as is", "Shipped to Cebu"]) expect(carStateFor(s, "paid")).toBeNull();
  });
  it("an old sale does not decide the car's status", () => {
    expect(isRecentSale("2026-11-20", "2026-11-28")).toBe(true);
    expect(isRecentSale("2026-03-20", "2026-11-28")).toBe(false);
    expect(isRecentSale(null, "2026-11-28")).toBe(false);
  });
});

// ---------- a sale across the months, from the whole rows (read from the live passbook, 2 Dec 2026) ----------
const OCT = "SALES MONITORING OCTOBER 2026", NOV = "SALES MONITORING NOVEMBER 2026", SEP = "SALES MONITORING SEPTEMBER 2026";
const srow = (o: Partial<SheetSaleRow>): SheetSaleRow => ({ tab: OCT, row: 10, plate: "NGR7230", buyer: "CRIZZA MAE CABUG-OS", saleType: "FINANCING", approval: "PENDING", agreedPrice: 640000, tradeIn: null, sheetBalance: null, state: "open", remarks: "", ...o });

describe("a sale across the months", () => {
  it("a yellow row goes on in a later month, which writes its payments again: the latest row is the sale (NGR7230)", () => {
    const sales = chainSales([srow({ tab: NOV, row: 29, approval: "APPROVED", sheetBalance: 0, state: "done" }), srow({ row: 47, sheetBalance: 620000, state: "carried" })]);
    expect(sales).toHaveLength(1);
    expect(sales[0].latest).toMatchObject({ tab: NOV, row: 29 });
  });
  it("September has no buyer column: a carried row is the same sale as the later row of the same car and price (NIP8302)", () => {
    const sales = chainSales([srow({ tab: SEP, row: 31, plate: "NIP8302", buyer: "", agreedPrice: 858000, state: "carried" }), srow({ row: 15, plate: "NIP8302", buyer: "EZEKIEL LANDICHO", agreedPrice: 858000, state: "done" })]);
    expect(sales.map((s) => [s.latest.buyer, s.rows.length])).toEqual([["EZEKIEL LANDICHO", 2]]);
  });
  it("a cancelled sale and the next buyer are different sales (NFL5789)", () => {
    const sales = chainSales([srow({ tab: SEP, row: 13, plate: "NFL5789", buyer: "", agreedPrice: 1115000, state: "cancelled" }), srow({ row: 23, plate: "NFL5789", buyer: "KENNETH BULANDOS", agreedPrice: 1090000, state: "cancelled" }), srow({ tab: NOV, row: 27, plate: "NFL5789", buyer: "ROSITA M. MACASIEB", agreedPrice: 950000, state: "done" })]);
    expect(sales).toHaveLength(3);
  });
  it("counts the trade-in, not the split, and the row's own balance decides: NBS7981 is paid (₱230,000 + the 2016 Montero ₱580,000)", () => {
    const r = srow({ row: 17, plate: "NBS7981", buyer: "DANIEL ANGELO PUMARA", saleType: "TRADE IN", approval: "", agreedPrice: 810000, tradeIn: { value: 580000, car: "2016 MITSUBISHI MONTERO TIM89", date: "2026-10-09" }, sheetBalance: 0, state: "done" });
    const pays = [pay({ tab: OCT, row: 17, stage: "full", plate: "NBS7981", amount: 230000, date: "2026-10-09" }), pay({ tab: OCT, row: 17, stage: "split", plate: "NBS7981", amount: 230000, date: "2026-10-10" })];
    const p = planSheetSale({ latest: r, rows: [r] }, pays, [{ id: "s1", plate: "NBS7981", buyer: "DANIEL ANGELO PUMARA", sourceKey: null, stage: "in_process" }]);
    expect(p).toMatchObject({ action: "update", saleId: "s1", paid: 810000, status: "paid", sheetBalance: 0, sheetRow: `${OCT} row 17` });
  });
  it("a red row cancels MAD's record of that buyer's sale, unless its papers already moved (NNV2135)", () => {
    const r = srow({ row: 12, plate: "NNV2135", buyer: "KYLA ARUTA", sheetBalance: 616000, state: "cancelled", remarks: "FINANCING / CANCELLED AS OF 10/19/2026" });
    const ex = (o: Partial<ExistingSale>): ExistingSale[] => [{ id: "k", plate: "NNV2135", buyer: "KYLA ARUTA", sourceKey: null, stage: "in_process", ...o }];
    expect(planSheetSale({ latest: r, rows: [r] }, [], ex({})).action).toBe("cancel");
    expect(planSheetSale({ latest: r, rows: [r] }, [], ex({ handedOff: true }))).toMatchObject({ action: "skip", saleId: "k" });
    expect(planSheetSale({ latest: r, rows: [r] }, [], [])).toMatchObject({ action: "skip" });
  });
  it("the Sold tab's FULLY PAID wins over the passbook's open balance, and a financed sale knows its lender before the payout (NIJ6385)", () => {
    const r = srow({ tab: "SALES MONITORING DECEMBER 2026", row: 5, plate: "NIJ6385", buyer: "INOCENTES V. AMOROSO", approval: "", agreedPrice: 460000, sheetBalance: 410000 });
    const pays = [pay({ tab: r.tab, row: 5, plate: "NIJ6385", amount: 20000 }), pay({ tab: r.tab, row: 5, plate: "NIJ6385", stage: "full", amount: 30000 })];
    expect(planSheetSale({ latest: r, rows: [r] }, pays, [], new Set(), true, null)).toMatchObject({ status: "partial", financing: "FINANCING" });
    expect(planSheetSale({ latest: r, rows: [r] }, pays, [], new Set(), true, { status: "FULLY PAID", firm: "gdfi" })).toMatchObject({ status: "paid", financing: "GDFI" });
    expect(planSheetSale({ latest: r, rows: [r] }, pays, [], new Set(), true, { status: "RESERVATION", firm: "" })).toMatchObject({ status: "partial" });
  });
  it("the Sold tab's CANCELLED wins, and a sale MAD cancelled is never made again (NEZ6982: traded back in for NGL7368)", () => {
    const r = srow({ row: 37, plate: "NEZ6982", buyer: "KHRISSY S. MANZANARES", saleType: "CASH", approval: "", agreedPrice: 789000, sheetBalance: 0, state: "verify" });
    const open: ExistingSale = { id: "k", plate: "NEZ6982", buyer: "KHRISSY S. MANZANARES", sourceKey: saleKey(OCT, "NEZ6982"), stage: "in_process" };
    expect(planSheetSale({ latest: r, rows: [r] }, [], [open], new Set(), true, { status: "CANCELLED", firm: "" }).action).toBe("cancel");
    expect(planSheetSale({ latest: r, rows: [r] }, [], [{ ...open, stage: "cancelled" }], new Set(), true, null)).toMatchObject({ action: "skip", saleId: "k" });
  });
  it("an older sale of the car never takes the newest sale's record", () => {
    const r = srow({ tab: SEP, plate: "WOB609", buyer: "PAOLO BENEDICT YLARDE", agreedPrice: 246000 });
    expect(planSheetSale({ latest: r, rows: [r] }, [], [{ id: "kevin", plate: "WOB609", buyer: "KEVIN DARWIN C. BALAYAN", sourceKey: null, stage: "in_process" }], new Set(), false).action).toBe("create");
  });
});
