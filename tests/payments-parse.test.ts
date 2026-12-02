import { describe, expect, it } from "vitest";
import { bankName, bankTabInfo, modeOf, parseBankTab, parseInLieuTab, parseSaleRows, parseSalesTab, rowState, salesColumns, salesTabInfo, stateOfFill } from "@/lib/payments/parse";
import { unreadLayout } from "@/lib/payments/sync-check";
import { wantedTabs } from "@/lib/payments/plan";

describe("which tab is which", () => {
  it("reads the bank, the account and the month out of a deposit tab's name", () => {
    expect(bankTabInfo("BDO DEPOSIT MONITORING - 3321 (NOV2026)")).toEqual({ account: "BDO 3321", month: "2026-11" });
    expect(bankTabInfo("SBTC DEPOSIT MONITORING - 5411 (NOV2026)")).toEqual({ account: "Security Bank 5411", month: "2026-11" });
    expect(bankTabInfo("SECURITY BANK DEPOSIT MONITORING - 5411 (SEPT2026)")).toEqual({ account: "Security Bank 5411", month: "2026-09" });
    expect(bankTabInfo("BDO DEPOSIT MONITORING - 3321 (JULY2026)")?.month).toBe("2026-07");
    expect(bankTabInfo("IN LIEU OF DOCS")).toBeNull();
    expect(bankTabInfo("Metrobank")).toBeNull();
  });
  it("reads the month of a sales tab", () => {
    expect(salesTabInfo("SALES MONITORING NOVEMBER 2026")).toEqual({ month: "2026-11" });
    expect(salesTabInfo("BDO SALES MONITORING JULY 2026")).toEqual({ month: "2026-07" });
    expect(salesTabInfo("SALES REPORT FEB")).toBeNull();
  });
});

describe("how the money moved", () => {
  it("reads the code staff write", () => {
    expect([modeOf("", "CSHD", ""), modeOf("", "DEPN", ""), modeOf("", "CM", ""), modeOf("", "DM", ""), modeOf("", "REM", ""), modeOf("", "ONLINE BT", "")]).toEqual(["Cash deposit", "Cash deposit", "Credit memo", "Debit memo", "Remittance", "Online transfer"]);
    expect([modeOf("", "56197", "CHECK"), modeOf("", "0000422943", "FT TO KMA - SPLIT"), modeOf("", "", "FT TO KMA"), modeOf("", "", "something")]).toEqual(["Check", "Fund transfer", "Fund transfer", "Other"]);
    expect(modeOf("CM", "", "")).toBe("Credit memo"); // the code may be in either column
  });
});

const BANK = [
  ["BDO ACCOUNT# 011398003321 BDO SALES ACCOUNT DEPOSIT SLIPS MONITORING  FOR THE MONTH OF NOVEMBER 2026 DATE", "TC", "CHECK NO.", "PARTICULARS", "PLATE NUMBER", "OUT DEBIT", "IN CREDIT", "BALANCE", "REMARKS", "TRANSACTION TYPE"],
  ["", "", "", "", "", "", "", "₱323,280.46"],
  ["11/3/2026", "", "DM", "REFUND – EXCESS PAYMENT OF 2026 TOYOTA AVANZA", "NLC 1144", "₱13,700.00", "", "₱309,580.46", "", "SALES RETURN"],
  ["11/3/2026", "", "CM", "RESERVATION PAYMENT OF 2025 MITSUBISHI MIRAGE G4", "NKH7462", "", "₱20,000.00", "₱329,580.46", "KARL SALES", "RESERVATION", "? MIRAGE NKH7462 RES 20K (EMAIL SAYS SB)?"],
  ["11/3/2026", "", "DM", "PROCESSING FEE FOR 2023 MITSUBISHI XPANDER", "DAR4015", "₱9,100.00", "", "₱320,480.46", "PROCESSING FEE"],
  ["11/3/2026", "", "DEPN", "FULL PAYMENT OF 2023 MITSUBISHI XPANDER", "DAR4015", "", "₱580,000.00", "₱899,580.46", "KARL SALES", "FULL PAYMENT"],
  ["11/20/2026", "", "", "", "", "", "", "₱78,330.46"],
  ["", "", "", "", "", "", "", ""],
];

describe("the lines of a deposit tab", () => {
  const lines = parseBankTab(BANK, "BDO DEPOSIT MONITORING - 3321 (NOV2026)");
  it("keeps the rows that have a date and money, and skips the title, the opening balance and the closing balance", () => {
    expect(lines.map((l) => l.row)).toEqual([3, 4, 5, 6]);
    expect(lines[0]).toMatchObject({ account: "BDO 3321", date: "2026-11-03", plate: "NLC1144", debit: 13700, credit: null, balance: 309580.46, type: "SALES RETURN", mode: "Debit memo" });
    expect(lines[1]).toMatchObject({ credit: 20000, debit: null, type: "RESERVATION", remarks: "KARL SALES", mode: "Credit memo", note: "? MIRAGE NKH7462 RES 20K (EMAIL SAYS SB)?" });
    expect(lines[3]).toMatchObject({ credit: 580000, mode: "Cash deposit", type: "FULL PAYMENT" });
  });
  it("a line with no type but a processing fee in its remarks is a processing fee; otherwise unlabelled", () => {
    expect(lines[2].type).toBe("PROCESSING FEE");
    const none = parseBankTab([["11/4/2026", "", "", "something", "", "", "₱100.00", "₱1,000.00"]], "BDO DEPOSIT MONITORING - 3321 (NOV2026)");
    expect(none[0].type).toBe("UNLABELLED");
  });
  it("a tab that is not a deposit tab gives nothing", () => {
    expect(parseBankTab(BANK, "IN LIEU OF DOCS")).toEqual([]);
  });
});

// the October-on header, as the real tab has it
const HEAD = ["NO", "TRANSACTION DETAILS SPLIT", "TYPE", "FINANCING (APPROVED?)", "APPROVAL DATE", "BUYER NAME", "CAR DETAILS DATE OF ENTRY", "YRM", "MAKE", "MODEL", "PLATE#", "AGREED PRICE",
  "RESERVATION BANK", "RESERVATION DATE", "AMOUNT", "AR NO.", "ADDITIONAL PAYMENT BANK", "ADDITIONAL PAYMENT DATE", "AMOUNT", "AR NO.", "FULL PAYMENT BANK", "FULL PAYMENT DATE", "AMOUNT", "AR NO.",
  "FINANCING PAYMENT BANK", "PAYMENT DATE", "FINANCING", "TRADE IN DATE", "YM", "MODEL", "PLATE#", "PRICE", "SPLIT BANK", "DATE", "SPLIT AMOUNT", "BALANCE", "REMARKS"];
const row = (cells: Record<number, string>) => { const r = Array.from({ length: 37 }, () => ""); for (const [i, v] of Object.entries(cells)) r[Number(i)] = v; return r; };

describe("the payments of the sales of a month", () => {
  const rows = [
    HEAD,
    row({}),
    row({ 0: "1", 1: "OK", 2: "FINANCING", 3: "PENDING", 5: "Maria Theresa B. Vicente", 10: "NKH7462", 11: "₱520,000.00", 12: "BDO", 13: "11/2/2026", 14: "₱20,000.00", 15: "1078", 20: "BDO", 21: "11/11/2026", 22: "₱70,000.00", 23: "2545", 24: "BDO", 25: "11/13/2026", 26: "₱430,000.00", 32: "BDO", 33: "11/13/2026", 34: "₱520,000.00" }),
    row({ 0: "4", 2: "CASH", 5: "ROMEO GARCIA JR.", 10: "NKN9618", 11: "₱580,000.00", 12: "SECURITY BANK", 13: "11/5/2026", 14: "₱20,000.00", 20: "SB", 21: "11/5/2026", 22: "₱560,000.00", 23: "2543" }),
    row({ 0: "53" }),
  ];
  const pays = parseSalesTab(rows, "SALES MONITORING NOVEMBER 2026");
  it("makes one entry for each stage that has an amount, with the bank, the date and the AR number", () => {
    const a = pays.filter((p) => p.plate === "NKH7462");
    expect(a.map((p) => [p.stage, p.bank, p.date, p.amount, p.arNo])).toEqual([["reservation", "BDO", "2026-11-02", 20000, "1078"], ["full", "BDO", "2026-11-11", 70000, "2545"], ["financing", "BDO", "2026-11-13", 430000, ""], ["split", "BDO", "2026-11-13", 520000, ""]]);
    expect(a[0]).toMatchObject({ buyer: "MARIA THERESA B. VICENTE", saleType: "FINANCING", agreedPrice: 520000, row: 3 });
  });
  it("calls Security Bank by one name and leaves out the empty rows", () => {
    const b = pays.filter((p) => p.plate === "NKN9618");
    expect(b.map((p) => [p.stage, p.bank, p.arNo])).toEqual([["reservation", "SECURITY BANK", ""], ["full", "SECURITY BANK", "2543"]]);
    expect(pays.every((p) => p.plate !== "")).toBe(true);
    expect([bankName("sb"), bankName("Security Bank"), bankName("SBTC"), bankName("bpi"), bankName("")]).toEqual(["SECURITY BANK", "SECURITY BANK", "SECURITY BANK", "BPI", ""]);
  });
});

// ---------- the other layouts of the year (read from the live sheet, 30 Nov 2026) ----------
describe("the columns are found by their header, whatever the month's layout", () => {
  it("October on: the places the tab has always had", async () => {
    const { salesColumns } = await import("@/lib/payments/parse");
    const c = salesColumns([HEAD]);
    expect([c.buyer, c.plate, c.agreed, c.type]).toEqual([5, 10, 11, 2]);
    expect(c.stages).toEqual([
      { stage: "reservation", bank: 12, date: 13, amount: 14, ar: 15 }, { stage: "additional", bank: 16, date: 17, amount: 18, ar: 19 }, { stage: "full", bank: 20, date: 21, amount: 22, ar: 23 },
      { stage: "financing", bank: 24, date: 25, amount: 26, ar: null }, { stage: "split", bank: 32, date: 33, amount: 34, ar: null },
    ]);
  });
  it("August and September: banks, but no buyer and no AR numbers", () => {
    const head = ["v NO", "STATUS", "CAR DETAILS DATE", "YRM", "MAKE", "MODEL", "PLATE#", "AGREED PRICE", "RESERVATION BANK", "RESERVATION DATE", "AMOUNT", "ADDITIONAL PAYMENT BANK", "ADDITIONAL PAYMENT DATE", "AMOUNT",
      "FULL PAYMENT BANK", "FULL PAYMENT DATE", "AMOUNT", "FINANCING PAYMENT BANK", "PAYMENT DATE", "FINANCING", "TRADE IN DATE", "YM", "MODEL", "PLATE#", "PRICE", "SPLIT BANK", "DATE", "SPLIT AMOUNT", "BALANCE", "REMARKS"];
    const rows = [head, ["", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "₱0.00"],
      ["1", "OK", "9/1/2026", "2019", "HYUNDAI", "TUCSON", "NCU6913", "₱480,000.00", "BDO", "8/31/2026", "₱280,000.00", "", "", "", "BDO", "9/1/2026", "₱200,000.00", "", "", "", "", "", "", "", "", "BDO", "9/1/2026", "₱480,000.00", "₱0.00"]];
    const p = parseSalesTab(rows, "SALES MONITORING SEPTEMBER 2026");
    expect(p.map((x) => [x.stage, x.plate, x.bank, x.date, x.amount])).toEqual([["reservation", "NCU6913", "BDO", "2026-08-31", 280000], ["full", "NCU6913", "BDO", "2026-09-01", 200000], ["split", "NCU6913", "BDO", "2026-09-01", 480000]]);
    expect(p[0]).toMatchObject({ buyer: "", agreedPrice: 480000, problems: [] });
  });
  it("March to July: no banks, a financing amount, and a DATE that belongs to the split", () => {
    const head = ["v NO", "DATE", "YRM", "MAKE", "MODEL", "PLATE#", "AGREED PRICE", "RESERVATION DATE", "AMOUNT", "ADDITIONAL PAYMENT DATE", "AMOUNT", "FULL PAYMENT DATE", "AMOUNT", "FINANCING", "PAYMENT DATE", "DATE", "SPLIT AMOUNT", "BALANCE"];
    const rows = [head, ["1", "", "2018", "HYUNDAI", "ACCENT", "NCQ6110", "₱308,000.00", "5/1/2026", "₱20,000.00", "", "", "5/8/2026", "₱73,000.00", "₱215,000.00", "5/19/2026", "5/13", "₱308,000.00", "₱0.00", "SAFC"],
      ["3", "", "2018", "LEXUS", "NX300", "NCQ9913", "₱1,050,000.00", "5/3/2026", "20k + 5k GCash"],
      ["4", "", "2020", "TOYOTA", "VIOS", "NGO3439", "₱410,000.00", "", "TBA"]];
    const p = parseSalesTab(rows, "SALES MONITORING MAY 2026");
    expect(p.filter((x) => x.plate === "NCQ6110").map((x) => [x.stage, x.date, x.amount])).toEqual([["reservation", "2026-05-01", 20000], ["full", "2026-05-08", 73000], ["financing", "2026-05-19", 215000], ["split", "2026-05-13", 308000]]);
    // an amount typed with more than a number is kept, and says what to check
    expect(p.find((x) => x.plate === "NCQ9913")).toMatchObject({ stage: "reservation", amount: 20000, problems: ['reservation amount read as 20000 from "20k + 5k GCash"'] });
    expect(p[0].raw).toMatchObject({ "PLATE#": "NCQ6110", "column 19": "SAFC" });
    expect(p.find((x) => x.plate === "NGO3439")).toMatchObject({ amount: 0, problems: ['reservation amount not understood: "TBA"', "reservation has no date"] });
  });
  it("bank tabs: January's car columns, March's extra columns, and a line with money but no date", () => {
    const jan = [["MAD SALES BDO ACCOUNT", "TC", "CHECK NO.", "YEAR MODEL", "MAKE", "MODEL DESCRIPTION", "PLATE NUMBER", "OUT DEBIT", "IN CREDIT", "BALANCE", "REMARKS"],
      ["", "", "", "", "", "", "", "", "", "₱980,821.94", "", "", "ALIGNMENT WITH SALES"],
      ["1/2/2026", "REM", "", "2015", "CHEVROLET", "SPIN", "ABO8368", "", "₱50,000.00", "₱1,030,821.94", "KARL SALES"]];
    expect(parseBankTab(jan, "BDO DEPOSIT MONITORING - 3321 (JAN2026)")).toEqual([expect.objectContaining({ row: 3, date: "2026-01-02", particulars: "2015 CHEVROLET SPIN", plate: "ABO8368", credit: 50000, balance: 1030821.94, remarks: "KARL SALES", type: "UNLABELLED", mode: "Remittance", problems: [] })]);
    const mar = [["BDO ACCOUNT", "TC", "CHECK NO.", "YEAR MODEL", "MAKE", "MODEL DESCRIPTION", "PLATE NUMBER", "OUT DEBIT", "IN CREDIT", "BALANCE", "REMARKS", "TRANSACTION TYPE", "", "AGREED"],
      ["3/2/2026", "", "", "2016", "HONDA", "CITY", "DDL5102", "", "₱20,000.00", "₱836,817.48", "KARL SALES", "RESERVATION", "check the AR", "350,000.00"]];
    expect(parseBankTab(mar, "BDO DEPOSIT MONITORING - 3321 (MAR2026)")[0]).toMatchObject({ plate: "DDL5102", credit: 20000, type: "RESERVATION", note: "check the AR" });
    const jul = [BANK[0], ["", "", "", "IN LIEU OF DOCS", "", "", "₱20,000.00", "₱681,456.44", "KARL SALES", "IN LIEU OF DOCS"]];
    expect(parseBankTab(jul, "BDO DEPOSIT MONITORING - 3321 (JULY2026)")).toEqual([expect.objectContaining({ date: null, credit: 20000, type: "IN LIEU OF DOCS", problems: ["no date"] })]);
  });
});

describe("the IN LIEU OF DOCS tab", () => {
  const head = ["Status", "Date Released", "Sales Person", "Buyer Name", "Unit", "Plate Number", "Days Pending", "Amount In Lieu", "Actual Amount Paid", "Bank", "Remaining Balance", "Sales Ref (when sold)", "Notes", "Verif. Flag", "", "IN LIEU OF DOCS – SUMMARY"];
  it("reads each sale's in-lieu amount and what of it was paid, and not the summary beside it", () => {
    const rows = [head,
      ["Not Yet Paid", "10/22/2026", "SWEET", "Kevin Darwin C. Balayan", "2013 MITSUBISHI MIRAGE GLS", "WOB 609", "40", "₱10,000.00", "₱0.00", "", "₱10,000.00", "", "Confirmed by Elli", "", "", "TOTAL OUTSTANDING BALANCE"],
      ["Paid", "", "", "", "2024 TOYOTA VELOZ", "DBO7181", "", "₱10,000.00", "₱10,000.00", "BDO", "₱0.00"],
      ["", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "Paid"]];
    const got = parseInLieuTab(rows, "IN LIEU OF DOCS");
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ row: 2, status: "Not Yet Paid", releasedOn: "2026-10-22", buyer: "KEVIN DARWIN C. BALAYAN", plate: "WOB609", amount: 10000, paid: 0, problems: [] });
    expect(got[1]).toMatchObject({ plate: "DBO7181", releasedOn: null, paid: 10000 });
  });
  it("is the one tab copied, not its backup or the logs", () => {
    expect(wantedTabs(["IN LIEU OF DOCS", "IN LIEU OF DOCS (BACKUP 26NOV2026)", "IN LIEU – PAYMENT LOG"])).toEqual([{ tab: "IN LIEU OF DOCS", kind: "inlieu", month: null }]);
  });
});

describe("the October-on tabs as the sheet really has them (2 Dec 2026): the titles on one row, a bare SPLIT column in front", () => {
  const titles = ["", "TRANSACTION DETAILS", "", "", "", "", "CAR DETAILS", "", "", "", "", "", "RESERVATION", "", "", "", "ADDITIONAL PAYMENT", "", "", "", "FULL PAYMENT", "", "", "", "FINANCING PAYMENT", "", "", "TRADE IN", "", "", "", "", "SPLIT"];
  const head = ["NO", "SPLIT", "TYPE", "FINANCING (APPROVED?)", "APPROVAL DATE", "BUYER NAME", "DATE OF ENTRY", "YRM", "MAKE", "MODEL", "PLATE#", "AGREED PRICE", "BANK", "RESERVATION DATE", "AMOUNT", "AR NO.",
    "BANK", "ADDITIONAL PAYMENT DATE", "AMOUNT", "AR NO.", "BANK", "FULL PAYMENT DATE", "AMOUNT", "AR NO.", "BANK", "PAYMENT DATE", "FINANCING", "DATE", "YM", "MODEL", "PLATE#", "PRICE", "BANK", "DATE", "SPLIT AMOUNT", "BALANCE", "REMARKS"];
  const nbs = ["14", "OK", "TRADE IN", "", "", "DANIEL ANGELO PUMARA", "10/9/2026", "2017", "NISSAN", "TERRA", "NBS7981", "₱810,000.00", "", "", "", "", "", "", "", "", "BDO", "10/9/2026", "₱230,000.00", "2455", "", "", "", "10/9/2026", "2016", "MITSUBISHI MONTERO", "TIM89", "₱580,000.00", "BDO", "10/10/2026", "₱230,000.00", "₱0.00", "TRADE IN 2016 MITSUBISHI MONTERO (P588,000) PENDING TURNOVER CONFIRMATION"];
  const kyla = ["8", "NOT YET", "FINANCING", "PENDING", "", "KYLA ARUTA", "10/6/2026", "2023", "SUZUKI", "ERTIGA", "NNV2135", "₱636,000.00", "BDO", "10/6/2026", "₱20,000.00", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "₱616,000.00", "FINANCING / CANCELLED AS OF 10/19/2026 - UNIT BACK ON SALE"];
  const rows = [titles, head, [], kyla, nbs];
  it("finds every column, and the SPLIT column in front is not a payment", () => {
    const c = salesColumns(rows);
    expect([c.hi, c.split, c.type, c.approval, c.buyer, c.plate, c.agreed, c.balance, c.remarks]).toEqual([1, 1, 2, 3, 5, 10, 11, 35, 36]);
    expect(c.trade).toEqual({ date: 27, year: 28, model: 29, plate: 30, price: 31 });
    expect(c.stages).toEqual([
      { stage: "reservation", bank: 12, date: 13, amount: 14, ar: 15 }, { stage: "additional", bank: 16, date: 17, amount: 18, ar: 19 }, { stage: "full", bank: 20, date: 21, amount: 22, ar: 23 },
      { stage: "financing", bank: 24, date: 25, amount: 26, ar: null }, { stage: "split", bank: 32, date: 33, amount: 34, ar: null },
    ]);
  });
  it("reads the payments of each row again (they were all lost)", () => {
    expect(parseSalesTab(rows, "SALES MONITORING OCTOBER 2026").filter((p) => p.plate === "NBS7981").map((p) => [p.stage, p.amount, p.date])).toEqual([["full", 230000, "2026-10-09"], ["split", 230000, "2026-10-10"]]);
  });
  it("reads each row as a whole: the trade-in, the sheet's balance, and what the fill and the remarks say", () => {
    const [k, n] = parseSaleRows(rows, "SALES MONITORING OCTOBER 2026", ["", "", "", "#f4cccc", "#d9ead3"]);
    expect(k).toMatchObject({ plate: "NNV2135", buyer: "KYLA ARUTA", splitStatus: "NOT YET", approval: "PENDING", sheetBalance: 616000, state: "cancelled", tradeIn: null });
    expect(n).toMatchObject({ plate: "NBS7981", saleType: "TRADE IN", sheetBalance: 0, state: "done", tradeIn: { value: 580000, car: "2016 MITSUBISHI MONTERO TIM89", date: "2026-10-09" }, problems: [] });
  });
  it("a tab whose rows have plates but give no sale is refused, so the last good copy stays", () => {
    expect(unreadLayout(rows, 2)).toBeNull();
    expect(unreadLayout([head, kyla, nbs, [...nbs.slice(0, 10), "ABC1234"]], 0)).toMatch(/columns changed/);
    expect(unreadLayout([head], 0)).toBeNull();
  });
});

describe("what a row's fill means", () => {
  it("red cancelled, yellow carried on, orange to check, green done; white says nothing", () => {
    expect(["#f4cccc", "#ea9999", "#ff0000", "#fff2cc", "#ffff00", "#ffe599", "#fce5cd", "#f9cb9c", "#d9ead3", "#b6d7a8", "#ffffff", ""].map(stateOfFill))
      .toEqual(["cancelled", "cancelled", "cancelled", "carried", "carried", "carried", "verify", "verify", "done", "done", null, null]);
  });
  it("a remark that the sale was cancelled counts even without the red", () => {
    expect(rowState("", "FINANCING / BACK ON SALE")).toBe("cancelled");
    expect(rowState("#d9ead3", "RES 20K GCASH; CHANGE UNIT TO 2023 CHANGAN ALSVIN")).toBe("cancelled");
    expect(rowState("#d9ead3", "IBABALIK SA CLIENT ANG RESERVATION")).toBe("done");
  });
});
