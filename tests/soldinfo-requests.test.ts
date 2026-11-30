import { describe, expect, it, vi } from "vitest";
import { jobFields, readAnswer, type SoldSheetDetails } from "@/lib/soldinfo/request-plan";
import { botOf, dispatch, grokbotConfig, isSoldSheetJob, SOLD_SHEET_ACTION, type JobStore } from "@/lib/grokbot/client";

vi.mock("server-only", () => ({}));

const f = (o: Record<string, unknown>) => ({ id: "x", filename: "a.jpg", stage: "in", doc_types: [], archive: null, archive_tag: null, read_status: "done", created_at: "2026-11-01T00:00:00Z", ...o });

describe("what MAD sends the sheet grokbot by itself", () => {
  it("a new sale: the car's own OR and CR (IN), the buyer's ID and the deed (OUT); the newest of each, read ones only", async () => {
    const { pickFiles } = await import("@/lib/soldinfo/auto");
    const rows = [
      f({ id: "cr-old", doc_types: ["certificate_of_registration"], created_at: "2026-10-01T00:00:00Z" }), f({ id: "cr-new", doc_types: ["certificate_of_registration"], created_at: "2026-11-02T00:00:00Z" }),
      f({ id: "or", doc_types: ["official_receipt"] }), f({ id: "id", stage: "out", doc_types: ["buyer_id"] }), f({ id: "deed", stage: "out", doc_types: ["deed_to_buyer"] }),
      f({ id: "ar", stage: "out", doc_types: ["other"] }), f({ id: "waiting", stage: "out", doc_types: ["buyer_id"], read_status: "pending", created_at: "2026-12-01T00:00:00Z" }),
      f({ id: "tr", archive: "transfer", archive_tag: "CR" }),
    ];
    expect(pickFiles(rows as never, "new_sale").map((p) => [p.doc, p.row.id]).sort()).toEqual([["buyer_id", "id"], ["cr", "cr-new"], ["deed", "deed"], ["or", "or"]]);
  });
  it("the transfer papers: the new OR and CR only; both are docs on hand, the CR alone is the transferred CR back", async () => {
    const { pickFiles, transferKind } = await import("@/lib/soldinfo/auto");
    const rows = [f({ id: "o", archive: "transfer", archive_tag: "OR" }), f({ id: "c", archive: "transfer", archive_tag: "CR" }), f({ id: "p", archive: "transfer", archive_tag: "PNP clearance" }), f({ id: "in-cr", doc_types: ["certificate_of_registration"] })];
    expect(pickFiles(rows as never, "transfer").map((p) => p.row.id).sort()).toEqual(["c", "o"]);
    expect([transferKind(["or", "cr"]), transferKind(["cr"]), transferKind(["or"]), transferKind([])]).toEqual(["transferred_orcr", "transferred_cr", "transferred_orcr", null]);
  });
  it("the job carries the details from MAD's records, and a release its day and who received the originals", () => {
    const details: SoldSheetDetails = { sales_agent: "DAVID", date_sold: "2026-11-28", transmission: "AT", agreed_price: 460000, buyer_address: "PASIG", row: null, between: null, replace: false, note: null, released_on: "2026-12-05", released_to: "the buyer", file_ids: [] };
    expect(jobFields({ plate: "NKF4771", kind: "new_sale", details, requestedBy: "Ella" }, [{ file_id: "f1", name: "a.jpg", doc: "cr", url: "https://x" }])).toMatchObject({ kind: "new_sale", plate: "NKF4771", sales_agent: "DAVID", date_sold: "2026-11-28", agreed_price: 460000, buyer_address: "PASIG", files: [{ doc: "cr" }] });
    expect(jobFields({ plate: "NKF4771", kind: "new_sale", details, requestedBy: null }, [])).not.toHaveProperty("released_on");
    expect(jobFields({ plate: "NKF4771", kind: "release", details, requestedBy: null }, [])).toMatchObject({ kind: "release", released_on: "2026-12-05", released_to: "the buyer", files: [] });
  });
  it("reads the grokbot's answer forgivingly", () => {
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
