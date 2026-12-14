import { describe, expect, it } from "vitest";
import { nextOrExpiry, orFromPapers } from "@/lib/docs/or-from-papers";

describe("the car's OR expiry from its scanned papers", () => {
  const or = (validUntil: string | null, plate: string | null = null) => ({ type: "official_receipt" as const, plate, validUntil });
  it("takes the latest valid-until on the official receipts", () => {
    expect(orFromPapers([or("2025-03-31"), or("2026-03-31"), { type: "certificate_of_registration", plate: null, validUntil: "2030-01-01" }], "NBR9511", "2026-12-14")).toBe("2026-03-31");
  });
  it("leaves out another car's receipt, an unread date and a date that cannot be an OR's", () => {
    expect(orFromPapers([or("2027-01-31", "ABC 1234"), or("2026-05-31", "NBR 9511")], "NBR9511", "2026-12-14")).toBe("2026-05-31");
    expect(orFromPapers([or(null), or("2014-12-31"), or("2035-01-01")], "NBR9511", "2026-12-14")).toBeNull();
  });
  it("fills an empty date and moves it forward, never back over a typed one", () => {
    expect(nextOrExpiry(null, "2027-03-31", false)).toBe("2027-03-31");
    expect(nextOrExpiry("2026-03-31", "2027-03-31", false)).toBe("2027-03-31");
    expect(nextOrExpiry("2027-03-31", "2026-03-31", false)).toBeNull();
    expect(nextOrExpiry("2027-03-31", "2027-03-31", true)).toBeNull();
    expect(nextOrExpiry("2027-03-31", null, true)).toBeNull();
  });
  it("moves back a date the scanner wrote when a person corrects the reading", () => {
    expect(nextOrExpiry("2028-03-31", "2027-03-31", true)).toBe("2027-03-31");
  });
});
