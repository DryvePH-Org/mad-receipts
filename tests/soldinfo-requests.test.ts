import { describe, expect, it } from "vitest";
import { checkRequest, jobFields, readAnswer } from "@/lib/soldinfo/request-plan";
import { botOf, dispatch, grokbotConfig, isSoldSheetJob, SOLD_SHEET_ACTION, type JobStore } from "@/lib/grokbot/client";

describe("what a person sends the sheet grokbot", () => {
  it("a new sale needs the agent and the date sold; the rest is optional and tidied", () => {
    expect(checkRequest({ plate: "nkf 4771", kind: "new_sale" })).toMatchObject({ ok: false, errors: { sales_agent: expect.any(String), date_sold: expect.any(String) } });
    const r = checkRequest({ plate: "nkf 4771", kind: "new_sale", sales_agent: "david", date_sold: "2026-11-28", transmission: "at", agreed_price: "₱460,000", replace: "on", between_from: "310", between_to: "311" });
    expect(r).toEqual({ ok: true, plate: "NKF4771", kind: "new_sale", details: { sales_agent: "DAVID", date_sold: "2026-11-28", transmission: "AT", agreed_price: 460000, buyer_address: null, row: null, between: [310, 311], replace: true, note: null } });
  });
  it("other events need only the plate; wrong values are named", () => {
    expect(checkRequest({ plate: "NKF4771", kind: "release" })).toMatchObject({ ok: true });
    expect(checkRequest({ plate: "AB1", kind: "dance", agreed_price: "a lot", transmission: "auto", row: "1", between_from: "5", between_to: "9" })).toMatchObject({ ok: false, errors: { plate: expect.any(String), kind: expect.any(String), agreed_price: expect.any(String), transmission: expect.any(String), row: expect.any(String), between: expect.any(String) } });
  });
  it("becomes the job of the spec, and its answer is read forgivingly", () => {
    const r = checkRequest({ plate: "NKF4771", kind: "transferred_cr", note: "new owner is the buyer" });
    if (!r.ok) throw new Error("expected ok");
    expect(jobFields({ ...r, requestedBy: "Ella" }, [{ file_id: "f1", name: "x_cr_1.jpg", doc: "cr", url: "https://x" }])).toMatchObject({ kind: "transferred_cr", plate: "NKF4771", note: "new owner is the buyer", requested_by: "Ella", files: [{ doc: "cr" }], row: null, between: null, replace: false });
    expect(readAnswer({ job_id: "j", ok: true, result: { row: 377, did: "added", summary: "Added NKF4771 in row 377.", flags: ["check J377", 4] } })).toEqual({ summary: "Added NKF4771 in row 377.", flags: ["check J377"], row: 377, did: "added" });
    expect(readAnswer(null)).toEqual({ summary: null, flags: [], row: null, did: null });
  });
});

describe("the sheet grokbot in the queue", () => {
  it("has its own line, and its jobs wait (never go to the scanner) until its address is set", async () => {
    expect(botOf(SOLD_SHEET_ACTION)).toBe("sold_sheet");
    expect(isSoldSheetJob("sold_sheet_update-abc")).toBe(true);
    const base = { GROKBOT_SCAN_WEBHOOK_URL: "https://scanner", GROKBOT_SCAN_WEBHOOK_SECRET: "s", GROKBOT_CALLBACK_SECRET: "c", APP_BASE_URL: "https://mad" };
    expect(grokbotConfig(base)?.lines?.sold_sheet).toBeUndefined();
    expect(grokbotConfig({ ...base, GROKBOT_SOLD_SHEET_WEBHOOK_URL: "https://sheetbot", GROKBOT_SOLD_SHEET_WEBHOOK_SECRET: "k" })?.lines?.sold_sheet).toEqual({ webhookUrl: "https://sheetbot", webhookSecret: "k" });
    const claimed: string[] = [];
    const store = { create: async () => undefined, get: async () => null, complete: async () => "ok", running: async () => 0, expire: async () => [],
      claim: async (bot: string) => { claimed.push(bot); return bot === "sold_sheet" ? [{ id: "sold_sheet_update-1", action: SOLD_SHEET_ACTION, bot: "sold_sheet", priority: 0, request: {} }] : []; } } as unknown as JobStore;
    const called: string[] = [];
    const fetchMock = (async (url: string) => { called.push(url); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    await dispatch({ store, config: grokbotConfig(base), fetch: fetchMock });
    expect(claimed).not.toContain("sold_sheet"); expect(called).toEqual([]);
    await dispatch({ store, config: grokbotConfig({ ...base, GROKBOT_SOLD_SHEET_WEBHOOK_URL: "https://sheetbot", GROKBOT_SOLD_SHEET_WEBHOOK_SECRET: "k" }), fetch: fetchMock });
    expect(called).toEqual(["https://sheetbot"]);
  });
});
