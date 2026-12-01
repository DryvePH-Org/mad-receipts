import { describe, expect, it } from "vitest";
import { isTestReceipt } from "@/lib/sync/process";

describe("test receipts", () => {
  it("only the browser tests' ZZT receipts count as test receipts, so the live server skips their jobs", () => {
    expect(isTestReceipt("ZZT-E2E-D329159")).toBe(true);
    expect(isTestReceipt("zzt-e2e-1")).toBe(true);
    expect(isTestReceipt("2556")).toBe(false);
    expect(isTestReceipt("AR-ZZT-1")).toBe(false);
    expect(isTestReceipt(null)).toBe(false);
  });
});
