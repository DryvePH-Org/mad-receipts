import { describe, expect, it } from "vitest";
import { deedTag, notarizedOf } from "@/lib/docs/notarized";
import type { Detection } from "@/lib/docs/types";

const deed = (over: Partial<Detection> = {}): Detection => ({ type: "deed_of_sale", confidence: 0.9, ...over });

describe("notarized deed tag", () => {
  it("reads the bot's answer, and a closed deed counts as notarized when nothing else was said", () => {
    expect(notarizedOf(deed({ notarized: true }))).toBe(true);
    expect(notarizedOf(deed({ notarized: false, deedKind: "closed" }))).toBe(false);
    expect(notarizedOf(deed({ deedKind: "closed" }))).toBe(true);
    expect(notarizedOf(deed())).toBeNull();
    expect(notarizedOf({ type: "government_id", confidence: 1, notarized: true })).toBeNull();
  });
  it("tags the deed line: one notarized page is enough, a clear no is Not notarized, otherwise not clear", () => {
    expect(deedTag([deed({ notarized: false }), deed({ notarized: true })]).label).toBe("Notarized");
    expect(deedTag([deed({ notarized: false })]).label).toBe("Not notarized");
    expect(deedTag([deed()]).label).toBe("Notarization not clear");
    expect(deedTag([]).label).toBe("Notarization not clear");
  });
});
