import { describe, expect, it } from "vitest";
import { rotationOf } from "@/lib/docs/car";
import { saveReading } from "@/lib/docs/service";
import type { Reading } from "@/lib/docs/reader";

/** One folder_files row behind the two calls saveReading makes: read the details, then write the reading. */
function oneRow(details: unknown) {
  const row = { details } as Record<string, unknown>;
  const admin = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { details: row.details } }) }) }),
      update: (patch: Record<string, unknown>) => ({ eq: async () => { Object.assign(row, patch); return { error: null }; } }),
    }),
  };
  return { row, admin: admin as never };
}

const reading = (rotation: Reading["rotation"]): Reading => ({ legible: true, rotation, detections: [{ type: "official_receipt", confidence: 0.9 }], notes: null });

describe("turning a photo upright", () => {
  it("a new scan keeps the turn a person chose", async () => {
    const { row, admin } = oneRow({ rotation: 180, turned: true, detections: [] });
    await saveReading(admin, { id: "f1" }, reading(0));
    expect(rotationOf(row.details as never)).toBe(180);
    expect((row.details as Record<string, unknown>).turned).toBe(true);
  });

  it("without a person's turn, the bot's turn is used", async () => {
    const { row, admin } = oneRow({ rotation: 90, detections: [] });
    await saveReading(admin, { id: "f1" }, reading(270));
    expect(rotationOf(row.details as never)).toBe(270);
    expect((row.details as Record<string, unknown>).turned).toBeUndefined();
  });
});
