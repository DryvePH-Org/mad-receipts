import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./fake-table-db";

vi.mock("server-only", () => ({}));

const car = (pending = 0) => ({
  folder: { plate_no: "ZZT0002", folder_name: "20 Toyota Vios (ZZT0002)" },
  files: [{ id: "f1", stage: "in", read_status: "done", details: {}, drive_url: "https://drive.google.com/file/secret" }, { id: "f2", stage: "in", read_status: pending ? "pending" : "failed", details: {} }],
  analysis: { files: [{ id: "f1", flags: ["check the owner JUAN DELA CRUZ"] }] },
  checklist: { items: [{ label: "Deed of Sale", stage: "available", present: false }] },
  pending,
});

function setup(jobStatus = "done", pending = 0) {
  const db = fakeDb({
    grokbot_jobs: [{ id: "docs_scan-aaaaaaaaaa", action: "docs_scan", plate_no: "ZZT0002", status: jobStatus, created_at: "2026-11-30T07:51:00.000Z", completed_at: null }],
    unit_workflow: [{ plate_no: "ZZT0002", scan_notified_at: null, docsbot_notice_sent_at: "2026-11-30T07:56:00.000Z", docs_approved_at: null }],
  });
  return { admin: db.client, loadCar: async (p: string) => (p === "ZZT0002" ? car(pending) : null) as never, now: () => new Date("2026-11-30T08:00:00.000Z") };
}
const get = async (query: string, deps: ReturnType<typeof setup>, token = "bot-token") => {
  const { handleBotStatus } = await import("@/lib/docs/bot-status");
  const res = await handleBotStatus(new Request(`https://mad.dryveph.io/api/bot/docs/status${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), deps);
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, cache: res.headers.get("cache-control") };
};

beforeEach(async () => { process.env.DOCSBOT_API_TOKEN = "bot-token"; (await import("@/lib/docs/bot-status")).resetStatusLimit(); });
afterEach(() => { delete process.env.DOCSBOT_API_TOKEN; });

describe("DocsBot asks how a car's scan stands", () => {
  it("is off without the token on the server, and refuses a missing or wrong token", async () => {
    delete process.env.DOCSBOT_API_TOKEN;
    expect((await get("?plate=ZZT0002", setup())).status).toBe(503);
    process.env.DOCSBOT_API_TOKEN = "bot-token";
    expect((await get("?plate=ZZT0002", setup(), "")).status).toBe(401);
    expect((await get("?plate=ZZT0002", setup(), "nope")).status).toBe(401);
  });
  it("refuses a bad plate or job id, and says when the car or job is unknown", async () => {
    expect((await get("?plate=AB1", setup())).status).toBe(400);
    expect((await get("", setup())).status).toBe(400);
    expect((await get("?scan_job_id=docs_scan-XYZ", setup())).status).toBe(400);
    expect((await get("?plate=NKF4771", setup())).status).toBe(404);
    expect((await get("?scan_job_id=docs_scan-ffffffffff", setup())).status).toBe(404);
  });
  it("says finished when no photo is waiting and no job is queued or sent; a job id finds its car", async () => {
    const done = await get("?plate=zzt 0002", setup("done"));
    expect(done.status).toBe(200);
    expect(done.cache).toBe("no-store");
    expect(done.body).toMatchObject({ ok: true, plate: "ZZT0002", finished: true, photos_total: 2, photos_pending: 0, photos_read: 1, photos_failed: 1, files_to_check: 1, papers_missing: ["Deed of Sale"], docsbot_notice_sent_at: "2026-11-30T07:56:00.000Z", approved: false });
    expect((await get("?scan_job_id=docs_scan-aaaaaaaaaa", setup("done"))).body).toMatchObject({ plate: "ZZT0002", finished: true });
    expect((await get("?plate=ZZT0002", setup("sent"))).body).toMatchObject({ finished: false });
    expect((await get("?plate=ZZT0002", setup("done", 1))).body).toMatchObject({ finished: false, photos_pending: 1 });
    // no photo links, no names of people
    const text = JSON.stringify(done.body);
    expect(text).not.toContain("drive.google.com");
    expect(text).not.toContain("JUAN");
  });
  it("answers a few requests a minute, then asks to wait", async () => {
    const deps = setup();
    for (let i = 0; i < 30; i++) await get("?plate=ZZT0002", deps);
    expect((await get("?plate=ZZT0002", deps)).status).toBe(429);
  });
});
