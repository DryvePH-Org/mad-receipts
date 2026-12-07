import { describe, expect, it } from "vitest";
import { dayOf, differences, sheetSteps, type SheetRowText } from "@/lib/soldinfo/chat-plan";

const row = (over: Partial<SheetRowText>): SheetRowText => ({ state: "open", remarks: "", needToDo: "", daily: "", next: "", liaison: "", liaisonStatus: "", docStatus: "", dateSold: "2026-10-10", ...over });

describe("the sheet next to MAD's sale record", () => {
  it("names what differs, like the BMW X3 GAJ5820 (date sold and sales agent), and takes a longer name of the same buyer as the same", () => {
    const d = differences({ agent: "SWEET", dateSold: "2026-11-27", agreedPrice: 1_000_000, buyer: "EDGAR ARSONADO BUTON" }, { sales: null, soldOn: "2026-11-26", agreedPrice: 1_000_000, buyer: "EDGAR BUTON" });
    expect(d.map((x) => x.field)).toEqual(["sales_agent", "date_sold"]);
    expect(d[0]).toEqual({ field: "sales_agent", sheet: "SWEET", mad: "" });
  });
  it("says nothing when they agree", () => {
    expect(differences({ agent: "david", dateSold: "2026-11-26", agreedPrice: 460000, buyer: "Juan Dela Cruz" }, { sales: "DAVID", soldOn: "2026-11-26", agreedPrice: 460000, buyer: "JUAN DELA CRUZ" })).toEqual([]);
  });
  it("calls a different buyer a difference", () => {
    expect(differences({ agent: "", dateSold: null, agreedPrice: null, buyer: "MARIA SANTOS" }, { sales: null, soldOn: null, agreedPrice: null, buyer: "JUAN CRUZ" }).map((x) => x.field)).toEqual(["buyer"]);
  });
});

describe("the transfer steps the sheet tells", () => {
  it("reads the days staff write in the remarks", () => {
    expect(sheetSteps(row({ state: "transferred", docStatus: "COMPLETED", liaisonStatus: "LTO - SUBMITTED TO JEP ON 10/23/26", remarks: "11/23 DOCS ON HAND" })))
      .toEqual({ out: { on: "2026-10-23" }, back: { on: "2026-11-23" }, released: null });
    expect(sheetSteps(row({ state: "released", liaisonStatus: "ORIG DOCS AT S' JEP FOR TRANSFER 10/16/26", remarks: "11/28/2026 RELEASE TO CLIENT" })))
      .toEqual({ out: { on: "2026-10-16" }, back: { on: null }, released: { on: "2026-11-28", to: "CLIENT" } });
    expect(sheetSteps(row({ state: "released", liaisonStatus: "LTO - SUBMITTED TO JEP ON 10/29/26", remarks: "11/24/26 RECEIVED BY GDFI STEFF" })).released).toEqual({ on: "2026-11-24", to: "GDFI STEFF" });
  });
  it("reads the bot's own remarks: the plate before the docs-on-hand day, and the release to the client or to the financing", () => {
    expect(sheetSteps(row({ state: "transferred", liaisonStatus: "COMPLETED", remarks: "ORIG DOCS ON HAND", daily: "NER9658  11/27/26 DOCS ON HAND" })).back).toEqual({ on: "2026-11-27" });
    expect(sheetSteps(row({ state: "released", liaisonStatus: "COMPLETED", daily: "NER9658  11/27/26 DOCS ON HAND", next: "11/29/26 RELEASE TO CLIENT" })))
      .toEqual({ out: { on: null }, back: { on: "2026-11-27" }, released: { on: "2026-11-29", to: "CLIENT" } });
    expect(sheetSteps(row({ state: "released", next: "11/29/26 RELEASE TO GDFI STEFF" })).released).toEqual({ on: "2026-11-29", to: "GDFI STEFF" });
  });
  it("reads the ways staff write the same steps without a day, or with a typo", () => {
    expect(sheetSteps(row({ state: "transferred", remarks: "ORIG DOCS ON HAND", daily: "ORIG DOCS AT S' JEP FOR TRANSFER" })).back).toEqual({ on: null });
    expect(sheetSteps(row({ state: "transferred", daily: "ORIG DOCS AT S' JEP FOR TRANSFER", next: "09/16/2026 orig docs received by client" })).released).toEqual({ on: "2026-09-16", to: "CLIENT" });
    expect(sheetSteps(row({ state: "attention", next: "11/11/26 RECIEVD BY GDFI STEF" })).released).toEqual({ on: "2026-11-11", to: "GDFI STEF" });
    expect(sheetSteps(row({ state: "attention", next: "11/11/26 RECEIVED GDFI STEF" })).released).toEqual({ on: "2026-11-11", to: "GDFI STEF" });
    expect(sheetSteps(row({ state: "attention", next: "10/06/2026 DOCS RECEIVED BY CLIENT" })).released).toEqual({ on: "2026-10-06", to: "CLIENT" });
    expect(sheetSteps(row({ state: "attention", next: "10/26/26 CLIENT RECEIVED ORIGINAL DOCS" })).released?.on).toBe("2026-10-26");
    expect(sheetSteps(row({ state: "open", daily: "ORIG DOCS AT S' LEO FOR TRANSFER 10/16/26" })).out).toEqual({ on: "2026-10-16" }); // Sir Leo, the other liaison
  });
  it("yellow with Sir Jep named and nothing on hand: with the liaison, day unknown; yellow without him: back at MAD", () => {
    expect(sheetSteps(row({ state: "transferred", remarks: "FOR TRANSFER, WITH JEP" }))).toEqual({ out: { on: null }, back: null, released: null });
    expect(sheetSteps(row({ state: "transferred", remarks: "" }))).toEqual({ out: { on: null }, back: { on: null }, released: null });
  });
  it("a white row with nothing written tells nothing", () => {
    expect(sheetSteps(row({}))).toEqual({ out: null, back: null, released: null });
  });
  it("reads a day without a year from the year of the sale, and the next year after a December sale", () => {
    expect(dayOf("11/23", "2026-10-10")).toBe("2026-11-23");
    expect(dayOf("01/05", "2026-12-20")).toBe("2027-01-05");
    expect(dayOf("13/40", "2026-10-10")).toBeNull();
  });
});
