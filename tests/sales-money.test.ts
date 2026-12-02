import { describe, expect, it } from "vitest";
import { inLieuOf, notifyDealOf, saleMoney, saleStatus, type SaleInput } from "@/lib/sales/money";
import { buildNotifications } from "@/lib/deal/status";
import { DEFAULT_SETTINGS } from "@/lib/deal/settings";

const sale = (o: Partial<SaleInput> = {}): SaleInput => ({ id: "s1", plate: "NKH7462", carText: "2020 TOYOTA VIOS", buyer: "JUAN", sales: "DAVID", financing: null, agreedPrice: 610000, soldOn: "2026-11-02", stage: "in_process",
  payments: [{ stage: "reservation", amount: 20000, paidOn: "2026-11-02", bank: "BDO", arNo: "1078" }, { stage: "full", amount: 70000, paidOn: "2026-11-09", bank: "BDO", arNo: "2545" }], ...o });

describe("a sale of the sheet as money", () => {
  it("balance is the price minus what came in, and it is due the allowed days after the first payment", () => {
    const m = saleMoney(sale(), 30);
    expect(m).toMatchObject({ price: 61_000_000, received: 9_000_000, balance: 52_000_000, dueDate: "2026-12-02", arNos: ["1078", "2545"] });
  });
  it("status: open, due soon, overdue, settled", () => {
    const m = saleMoney(sale(), 30);
    expect(saleStatus(m, "2026-11-20")).toBe("open");
    expect(saleStatus(m, "2026-11-28")).toBe("soon");
    expect(saleStatus(m, "2026-12-10")).toBe("overdue");
    expect(saleStatus(saleMoney(sale({ agreedPrice: 90000 }), 30), "2026-12-10")).toBe("settled");
  });
  it("more paid than the price is a balance of zero, never negative; no price means nothing to chase", () => {
    expect(saleMoney(sale({ agreedPrice: 50000 }), 30).balance).toBe(0);
    expect(saleMoney(sale({ agreedPrice: null }), 30)).toMatchObject({ balance: 0, dueDate: null });
  });
  it("a financed sale waits for the lender until its payout is in", () => {
    const wait = saleMoney(sale({ financing: "BDO", agreedPrice: 90000 }), 30);
    expect(saleStatus(wait, "2026-11-20")).toBe("lender");
    const paid = saleMoney(sale({ financing: "BDO", agreedPrice: 90000, payments: [...sale().payments, { stage: "financing", amount: 5, paidOn: "2026-11-15", bank: "BDO", arNo: null }] }), 30);
    expect(saleStatus(paid, "2026-11-20")).toBe("settled");
  });
  it("the reminder rules work on it, and a reminder opens the car by plate", () => {
    const list = buildNotifications([notifyDealOf(saleMoney(sale(), 30))], DEFAULT_SETTINGS.reminders, "2026-12-10");
    expect(list.map((n) => [n.key, n.dealId])).toEqual([["od-NKH7462", "NKH7462"]]);
    expect(list[0].title).toContain("JUAN");
  });
});

describe("a sale the sheets call fully paid", () => {
  it("has no balance and is never overdue, even when the passbook holds only the reservation (NIJ6385)", () => {
    const m = saleMoney(sale({ agreedPrice: 460000, payments: [{ stage: "reservation", amount: 20000, paidOn: "2026-10-14", bank: null, arNo: null }], paymentStatus: "paid" }), 30);
    expect(m.balance).toBe(0);
    expect(m.dueDate).toBeNull();
    expect(saleStatus(m, "2026-12-01")).not.toBe("overdue");
    const notYet = saleMoney(sale({ agreedPrice: 460000, payments: [{ stage: "reservation", amount: 20000, paidOn: "2026-10-14", bank: null, arNo: null }], paymentStatus: "partial" }), 30);
    expect(notYet.balance).toBe(44_000_000);
  });
});

describe("in lieu of docs (the passbook's IN LIEU OF DOCS tab)", () => {
  const sale = (over: Partial<SaleInput>): SaleInput => ({ id: "w", plate: "WOB609", carText: "2013 MITSUBISHI MIRAGE GLS", buyer: "KEVIN DARWIN C. BALAYAN", sales: "SWEET", financing: null, agreedPrice: 210000, soldOn: "2026-10-22", stage: "released", payments: [{ stage: "full", amount: 200000, paidOn: "2026-10-22", bank: "BDO", arNo: null }], ...over });
  it("is never a balance to chase: WOB609's ₱10,000 in lieu leaves nothing overdue", () => {
    const m = saleMoney(sale({ inLieu: { amount: 10000, paid: 0, status: "Not Yet Paid" } }), 30);
    expect(m).toMatchObject({ balance: 0, dueDate: null, lieu: 1_000_000, lieuOpen: 1_000_000, lieuStatus: "Not Yet Paid" });
    expect(saleStatus(m, "2026-12-02")).toBe("settled");
  });
  it("a sale without it still owes what is left", () => {
    expect(saleMoney(sale({}), 30).balance).toBe(1_000_000);
  });
  it("belongs to the same plate and the same buyer (WOB609 was sold twice)", () => {
    const rows = [{ plate_no: "WOB609", buyer: "PAOLO BENEDICT YLARDE", amount: 6000, paid: 0, status: "Not Yet Paid" }, { plate_no: "WOB609", buyer: "KEVIN DARWIN C. BALAYAN", amount: "10000", paid: "0", status: "Not Yet Paid" }];
    expect(inLieuOf({ plate: "WOB609", buyer: "KEVIN BALAYAN" }, rows, 2)?.amount).toBe(10000);
    expect(inLieuOf({ plate: "WOB609", buyer: "PAOLO YLARDE" }, rows, 2)?.amount).toBe(6000);
    expect(inLieuOf({ plate: "WOB609", buyer: "SOMEONE ELSE" }, rows, 2)).toBeNull();
    const cua = [{ plate_no: "NBM7701", buyer: "RODRIGO CUA JR. (AR: PAOLO CUA)", amount: 10000, paid: 0, status: "Not Yet Paid" }];
    expect(inLieuOf({ plate: "NBM7701", buyer: "RODRIGO CUA JR." }, cua, 1)?.amount).toBe(10000);
    expect(inLieuOf({ plate: "NBM7701", buyer: "PAOLO CUA" }, cua, 1)?.amount).toBe(10000);
    expect(inLieuOf({ plate: "DBO7181", buyer: "JUAN" }, [{ plate_no: "DBO7181", buyer: "", amount: 10000, paid: 10000, status: "Paid" }], 1)?.paid).toBe(10000);
  });
});

describe("the passbook's own row decides (migration 94)", () => {
  const base = (over: Partial<SaleInput>): SaleInput => ({ id: "n", plate: "NBS7981", carText: "2017 NISSAN TERRA", buyer: "DANIEL ANGELO PUMARA", sales: "", financing: null, agreedPrice: 810000, soldOn: "2026-10-09", stage: "in_process",
    payments: [{ stage: "full", amount: 230000, paidOn: "2026-10-09", bank: "BDO", arNo: "2455" }, { stage: "split", amount: 230000, paidOn: "2026-10-10", bank: "BDO", arNo: null }], ...over });
  it("a split is not money in, and a trade-in is", () => {
    expect(saleMoney(base({}), 30)).toMatchObject({ received: 23_000_000, balance: 58_000_000, paymentCount: 1 });
    const m = saleMoney(base({ payments: [...base({}).payments, { stage: "trade_in", amount: 580000, paidOn: "2026-10-09", bank: null, arNo: null }] }), 30);
    expect(m).toMatchObject({ received: 81_000_000, balance: 0, dueDate: null });
  });
  it("the sheet's BALANCE wins over MAD's sum, and a green row is done", () => {
    expect(saleMoney(base({ sheetBalance: 0 }), 30).balance).toBe(0);
    expect(saleMoney(base({ sheetBalance: 616000 }), 30).balance).toBe(61_600_000);
    expect(saleMoney(base({ sheetBalance: 5000, sheetState: "done" }), 30).balance).toBe(0);
    expect(saleMoney(base({ sheetBalance: -20000 }), 30).balance).toBe(0); // a refund to the buyer is not a balance
  });
  it("a red row is a cancelled sale", () => {
    expect(saleStatus(saleMoney(base({ sheetState: "cancelled", sheetBalance: 616000 }), 30), "2026-12-02")).toBe("cancelled");
  });
  it("a financed sale whose lender has not paid out is not late", () => {
    const m = saleMoney(base({ financing: "GDFI", sheetBalance: 410000, payments: [{ stage: "reservation", amount: 20000, paidOn: "2026-10-14", bank: "BDO", arNo: "2423" }] }), 30);
    expect(m.dueDate).toBeNull();
    expect(saleStatus(m, "2026-12-02")).not.toBe("overdue");
  });
});
