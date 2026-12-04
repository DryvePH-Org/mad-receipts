import { describe, expect, it } from "vitest";
import { cancelledInMad, followSold, otherBuyer, releaseDayOf, sameBuyerLoose, tabOrder, typoSameBuyer, type SoldRowFacts } from "@/lib/sales/sold-follow";

const row = (over: Partial<SoldRowFacts>): SoldRowFacts => ({ tab: "Nov2026_Sold", row: 1, plate: "NIJ6385", status: "RESERVATION", salesman: ["SWEET"], buyer: "INOCENTES V. AMOROSO", agreedPrice: 460000, reservationDate: "2026-10-14", releaseDate: null, financing: "GDFI", ...over });

describe("the Sold tabs of the Sell sheet", () => {
  it("rank newer tabs higher, and a year's Jan-Sept ledger just below its January", () => {
    expect(tabOrder("Dec2026_Sold")).toBeGreaterThan(tabOrder("Nov2026_Sold"));
    expect(tabOrder("Sept2026_Sold")).toBe(202609);
    expect(tabOrder("Jan-Sept2026_Sold")).toBe(202600);
    expect(tabOrder("Jan2026_Sold")).toBeGreaterThan(tabOrder("Jan-Sept2026_Sold"));
    expect(tabOrder("HOLD")).toBe(0);
  });
  it("follow each car's latest row: the Vios NIJ6385 is fully paid in December, so it is Sold on the day it was released", () => {
    const [f] = followSold([row({ tab: "Oct2026_Sold", row: 24 }), row({ tab: "Nov2026_Sold", row: 3 }), row({ tab: "Dec2026_Sold", row: 3, status: "FULLY PAID", releaseDate: "2026-12-01" })]);
    expect(f).toMatchObject({ plate: "NIJ6385", tab: "Dec2026_Sold", want: "Sold", day: "2026-12-01", agent: "SWEET", payStatus: "paid", soldOn: "2026-10-14" });
  });
  it("a reservation is Reserved from the day it was reserved; a cancelled latest row tells nothing", () => {
    expect(followSold([row({ plate: "NCQ9913", tab: "Dec2026_Sold", reservationDate: "2026-11-30", salesman: ["ELLA"] })])[0]).toMatchObject({ want: "Reserved", day: "2026-11-30", agent: "ELLA", payStatus: "partial" });
    expect(followSold([row({ status: "CANCELLED" })])[0].want).toBeNull();
  });
  it("name the buyers whose sale was cancelled, so MAD's record for them is known to be a sale that did not happen (NFL5789)", () => {
    const [f] = followSold([
      row({ plate: "NFL5789", tab: "Oct2026_Sold", status: "CANCELLED", buyer: "KENNETH BULANDOS" }),
      row({ plate: "NFL5789", tab: "Nov2026_Sold", status: "FULLY PAID", buyer: "ROSITA M. MACASIEB", releaseDate: "2026-11-17" }),
    ]);
    expect(f.buyer).toBe("ROSITA M. MACASIEB");
    expect(f.cancelledBuyers).toEqual(["KENNETH BULANDOS"]);
  });
});

describe("the same buyer", () => {
  it("takes a one-word name as the first word of the full one, and still tells different people apart", () => {
    expect(sameBuyerLoose("SHERICO", "SHERICO CASTILLO VICEDA")).toBe(true);
    expect(sameBuyerLoose("EDGAR BUTON", "EDGAR ARSONADO BUTON")).toBe(true);
    expect(sameBuyerLoose("HAZEL SAN JUAN", "ANDRELLE S. VICARIO")).toBe(false);
    expect(sameBuyerLoose("PAOLO CUA", "RODRIGO CUA JR.")).toBe(false);
  });
});

describe("the same buyer with a typo", () => {
  it("are the obvious ones of the Data check, and different people are not", () => {
    expect(typoSameBuyer("JOHN XEDRIC PAZZINAGAN", "JOHN XEDRIC PAZZIUAGAN")).toBe(true);
    expect(typoSameBuyer("MARYWIN DE GRANO", "MARYNIN DE GRANO")).toBe(true);
    expect(typoSameBuyer("CARLO FAJARDO", "CARLOS L. FAJARDO JR.")).toBe(true);
    expect(typoSameBuyer("JAVE MACEDA", "JAN VIKTOR MACEDA")).toBe(false);
    expect(typoSameBuyer("RODRIGO CUA JR.", "PAOLO CUA")).toBe(false);
    expect(typoSameBuyer("HAZEL SAN JUAN", "ANDRELLE S. VICARIO")).toBe(false);
  });
});

describe("a sale MAD cancelled", () => {
  it("is found by the row it was made from or by its buyer, so the Sold tab never makes it again (CBD5045)", () => {
    const cancelled = [{ buyer: "JENNYLYN C. HUY", source_key: "sold|Oct2026_Sold|53" }, { buyer: "MATHEW A. DELA CRUZ", source_key: "ft|CBD5045|2026-10-30|JENNYLYNNCRU" }];
    expect(cancelledInMad({ tab: "Oct2026_Sold", row: 53, buyer: "SOMEONE ELSE" }, cancelled)).toBe(cancelled[0]);
    expect(cancelledInMad({ tab: "Nov2026_Sold", row: 8, buyer: "JENNYLYN HUY" }, cancelled)).toBe(cancelled[0]);
    expect(cancelledInMad({ tab: "Nov2026_Sold", row: 8, buyer: "ANDRELLE S. VICARIO" }, cancelled)).toBeNull();
    expect(cancelledInMad({ tab: "Nov2026_Sold", row: 8, buyer: "" }, cancelled)).toBeNull();
  });
});

describe("a car sold again (NDZ7659: Dwight in August, Sherico in November)", () => {
  it("is another buyer only when it is another person, not the same name spelled differently", () => {
    expect(otherBuyer("DWIGHT RAVEN CRUZ", "SHERICO CASTILLO VICEDA")).toBe(true);
    expect(otherBuyer("SHERICO", "SHERICO CASTILLO VICEDA")).toBe(false);
    expect(otherBuyer("JOHN XEDRIC PAZZINAGAN", "JOHN XEDRIC PAZZIUAGAN")).toBe(false);
    expect(otherBuyer(null, "SHERICO CASTILLO VICEDA")).toBe(false);
  });
  it("is sold, for the SOLD INFORMATION sheet, on the day it was released to that buyer", () => {
    const rows = [
      { tab: "Aug2026_Sold", row: 17, plate: "NDZ7659", buyer: "DWIGHT RAVEN CRUZ", releaseDate: "2026-08-10" },
      { tab: "Nov2026_Sold", row: 35, plate: "NDZ7659", buyer: "SHERICO CASTILLO VICEDA", releaseDate: "2026-11-26" },
    ];
    expect(releaseDayOf(rows, "NDZ7659", "SHERICO")).toBe("2026-11-26");
    expect(releaseDayOf(rows, "NDZ7659", "DWIGHT RAVEN CRUZ")).toBe("2026-08-10");
    expect(releaseDayOf([{ ...rows[1], releaseDate: null }], "NDZ7659", "SHERICO")).toBeNull(); // only reserved: the reservation stays the date sold
    expect(releaseDayOf(rows, "NDZ7659", null)).toBeNull();
  });
});
