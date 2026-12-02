import { describe, expect, it } from "vitest";
import { featureOn, switchedOffModules } from "@/lib/features";

// Modules the owner switched off (2 Dec 2026): the voice receipt and Repairs. Each comes back with one setting.
describe("the on/off switches", () => {
  it("are off unless the setting says on", () => {
    expect(featureOn("VOICE_RECEIPT", {})).toBe(false);
    expect(featureOn("VOICE_RECEIPT", { VOICE_RECEIPT: "" })).toBe(false);
    expect(featureOn("VOICE_RECEIPT", { VOICE_RECEIPT: "no" })).toBe(false);
    expect(featureOn("VOICE_RECEIPT", { VOICE_RECEIPT: " On " })).toBe(true);
    expect(featureOn("REPAIRS", { REPAIRS: "on" })).toBe(true);
  });
  it("hide the Repairs module while it is off", () => {
    expect(switchedOffModules({})).toEqual(["repairs"]);
    expect(switchedOffModules({ REPAIRS: "on" })).toEqual([]);
  });
  it("keep the sold-sheet bot off unless switched on", () => {
    expect(featureOn("SOLD_SHEET_BOT", {})).toBe(false);
    expect(featureOn("SOLD_SHEET_BOT", { SOLD_SHEET_BOT: "on" })).toBe(true);
  });
});

describe("the sold-sheet bot while it is off", () => {
  it("is sent nothing", async () => {
    const { autoSoldSheet } = await import("@/lib/soldinfo/auto");
    expect(await autoSoldSheet("ZZT4821", "new_sale", null)).toEqual({ sent: false, reason: "the sheet bot is switched off (SOLD_SHEET_BOT=on brings it back)" });
  });
});

