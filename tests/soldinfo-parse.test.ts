import { describe, expect, it } from "vitest";
import { soldInfoRows, stateOfColor } from "@/lib/soldinfo/parse";

// the SOLD - FOR TRANSFER tab as the bridge shows it (made-up people, the real layout: columns A–AI, month headings, colours by status)
const row = (cells: Record<number, string>) => Array.from({ length: 35 }, (_, i) => cells[i] ?? "");
const TAB = [
  row({ 0: "SALES", 1: "YR MODEL", 2: "MAKE", 3: "MODEL/SERIES", 4: "PLATE", 21: "AGREED PRICE", 22: "DATE SOLD", 23: "BUYER DETAILS NAME", 33: "DAILY REMARKS", 34: "NEXT PROCEDURE" }),
  row({ 0: "JUNE 2026" }),
  row({ 0: "DAVID", 1: "2019", 2: "TOYOTA", 3: "VIOS", 4: "NKF 4771", 6: "AT", 9: "MR2B29F30K1234567", 15: "JUAN SANTOS", 17: "PASIG DISTRICT", 18: "5/16/27", 21: "₱460,000.00", 22: "6/27/2026", 23: "MARIA CRUZ", 24: "9171234567", 34: "11/25/2026 RELEASE TO CLIENT" }),
  row({ 0: "NOVEMBER 2026" }),
  row({ 0: "ELLA", 2: "GEELY", 3: "COOLRAY", 4: "NGA8085", 21: "TBA", 22: "11/31/2026", 23: "APRIL JOY" }),
  row({ 0: "SWEET", 2: "BMW", 3: "X3", 4: "2026-01-12", 9: "WBAWZ310400S3852" }), // a date typed where the plate goes: kept, said so
  row({ 33: "52" }), // a count at the end
];

describe("the SOLD - FOR TRANSFER tab", () => {
  it("reads each car row under its month, by column letter, with the colour as the transfer's state", () => {
    const rows = soldInfoRows(TAB, ["", "", "#00ff00", "", "#ffff00", "#ffffff", ""]);
    expect(rows.map((r) => [r.row.row_no, r.row.month_block, r.row.plate_no, r.row.state])).toEqual([[3, "June 2026", "NKF4771", "released"], [5, "November 2026", "NGA8085", "transferred"], [6, "November 2026", "", "open"]]);
    expect(rows[0].row).toMatchObject({ sales_agent: "DAVID", agreed_price: 460000, date_sold: "2026-06-27", buyer: "MARIA CRUZ", buyer_contact: "09171234567", registered_owner: "JUAN SANTOS", cr_office: "PASIG DISTRICT", latest_or: "5/16/27", next_procedure: "11/25/2026 RELEASE TO CLIENT", problems: [] });
    expect(rows[0].row.raw).toMatchObject({ PLATE: "NKF 4771", "AGREED PRICE": "₱460,000.00" });
  });
  it("keeps a row it cannot fully read, and says what to check", () => {
    const rows = soldInfoRows(TAB);
    expect(rows[1].row.problems).toEqual(['agreed price not understood: "TBA"', 'date sold not understood: "11/31/2026"']);
    expect(rows[2].row.problems).toEqual(['plate: a date was typed where the plate goes ("2026-01-12")']);
    expect(rows.every((r) => r.row.state === "open")).toBe(true); // no colours known: every row is open
  });
  it("tells the colours apart: white is open, yellow transferred, green released, red needs attention", () => {
    expect(["#ffffff", "#ffff00", "#fff2cc", "#00ff00", "#b7e1cd", "#d9ead3", "#cfe2f3", "", "nonsense"].map(stateOfColor)).toEqual(["open", "transferred", "transferred", "released", "released", "released", "open", "open", "open"]);
    // red, light or strong, needs attention (the sheet's #ea9999 and #dd7e6b)
    expect(["#ea9999", "#dd7e6b", "#f4cccc", "#ff0000", "#e6b8af"].map(stateOfColor)).toEqual(["attention", "attention", "attention", "attention", "attention"]);
  });
});
