import { describe, expect, it } from "vitest";
import { expiryFromSchedule, nextOrExpiry, orFromPapers, scheduleDay } from "@/lib/docs/or-from-papers";

describe("the car's OR expiry from its scanned papers", () => {
  const or = (validUntil: string | null, plate: string | null = null, documentDate: string | null = null, orKind: "registration" | "last" | null = null) => ({ type: "official_receipt" as const, plate, validUntil, documentDate, orKind });
  it("takes the latest valid-until on the official receipts", () => {
    expect(orFromPapers([or("2025-03-31"), or("2026-03-31"), { type: "certificate_of_registration", plate: null, validUntil: "2030-01-01" }], "NBR9511", "2026-12-14")).toEqual({ date: "2026-03-31", how: "scanner" });
  });
  it("leaves out another car's receipt, an unread date and a date that cannot be an OR's", () => {
    expect(orFromPapers([or("2027-01-31", "ABC 1234"), or("2026-05-31", "NBR 9511")], "NBR9511", "2026-12-14")?.date).toBe("2026-05-31");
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

  it("knows the LTO renewal schedule of a plate: last digit the month, the one before it the week", () => {
    expect(scheduleDay("NBR 9511", 2027)).toBe("2027-01-07"); // 1: January; 1: by the 7th
    expect(scheduleDay("ABC1240", 2027)).toBe("2027-10-14"); // 0: October; 4: by the 14th
    expect(scheduleDay("ABC1272", 2027)).toBe("2027-02-21");
    expect(scheduleDay("ABC1292", 2028)).toBe("2028-02-29"); // 9: the end of the month, a leap year
    expect(scheduleDay("ABC123", 2027)).toBe("2027-03-07"); // an older 3-digit plate
    expect(scheduleDay("136604", 2027)).toBeNull(); // a conduction number: no schedule
  });
  it("works the expiry out from the payment: the nearest deadline, a year on (three for a first registration)", () => {
    expect(expiryFromSchedule("NBR9511", "2026-01-05", null)).toBe("2027-01-07"); // on time
    expect(expiryFromSchedule("NBR9511", "2025-12-10", null)).toBe("2027-01-07"); // early, for the January 2026 deadline
    expect(expiryFromSchedule("NBR9511", "2026-04-20", null)).toBe("2027-01-07"); // late, still for January 2026
    expect(expiryFromSchedule("NBR9511", "2024-05-02", 2024)).toBe("2027-01-07"); // a new 2024 car: three years
    expect(expiryFromSchedule("NBR9511", "2024-05-02", 2024, false)).toBe("2025-01-07"); // a renewal slip: one year
    // as on NHD3140 (a 2023 car, registration OR paid 27 Jan 2023, October by the 14th) and NEX7448 (2021, paid 26 May 2021, August by the 14th)
    expect(expiryFromSchedule("NHD3140", "2023-01-27", 2023)).toBe("2025-10-14");
    expect(expiryFromSchedule("NEX7448", "2021-05-26", 2021)).toBe("2024-08-14");
  });
  it("uses the schedule only for a registration OR with a payment date and no printed date, and only when it is later", () => {
    expect(orFromPapers([or(null, "NBR9511", "2026-01-05", "last")], "NBR9511", "2026-12-14")).toEqual({ date: "2027-01-07", how: "plate schedule" });
    expect(orFromPapers([or(null, null, "2026-01-05", null)], "NBR9511", "2026-12-14")).toBeNull(); // not known to be a registration (a chattel annotation receipt)
    expect(orFromPapers([or("2027-06-30", null, "2026-01-05", "last")], "NBR9511", "2026-12-14")).toEqual({ date: "2027-06-30", how: "scanner" }); // printed wins on its own receipt
    expect(orFromPapers([or("2026-01-31"), or(null, null, "2026-01-05", "registration")], "NBR9511", "2026-12-14")).toEqual({ date: "2027-01-07", how: "plate schedule" }); // a newer payment
    expect(orFromPapers([or("2027-03-31"), or(null, null, "2026-01-05", "registration")], "NBR9511", "2026-12-14")).toEqual({ date: "2027-03-31", how: "scanner" });
  });
});

describe("the undated ORs read again", () => {
  it("picks an OR with no valid-until and no payment date, never a person's correction", async () => {
    const { undatedOrPhotos } = await import("@/lib/docs/or-reread");
    const row = (id: string, detections: unknown[], edited = false) => ({ id, plate_no: "NBR9511", stage: "in", details: { detections, ...(edited ? { edited: true } : {}) } as never });
    const rows = [
      row("a", [{ type: "official_receipt", validUntil: null }, { type: "certificate_of_registration" }]),
      row("b", [{ type: "official_receipt", validUntil: "2027-01-31" }]),
      row("c", [{ type: "official_receipt", validUntil: null, documentDate: "2026-01-05" }]),
      row("d", [{ type: "official_receipt", validUntil: null }], true),
      row("e", [{ type: "certificate_of_registration" }]),
    ];
    expect(undatedOrPhotos(rows).map((r) => r.id)).toEqual(["a"]);
  });
});
