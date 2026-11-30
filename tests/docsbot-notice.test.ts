import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./fake-table-db";

vi.mock("server-only", () => ({}));

const SECRET = "notice-secret-do-not-log";
const URL_ = "https://docsbot.example/webhook?k=hidden";
const NOW = new Date("2026-11-30T08:00:00.000Z");

// a car as loadCar gives it: 3 IN photos (2 read, 1 failed, one a lookalike), 1 OUT photo, the papers checklist
const car = (over: Record<string, unknown> = {}) => ({
  folder: { plate_no: "ZZT0002", folder_name: "20 Toyota Vios 1.3 E MT (ZZT0002)" },
  files: [
    { id: "f1", stage: "in", read_status: "done", details: { lookalike: "NKF4771" } },
    { id: "f2", stage: "in", read_status: "done", details: {} },
    { id: "f3", stage: "in", read_status: "failed", details: {} },
    { id: "o1", stage: "out", read_status: "done", details: {} },
  ],
  analysis: { files: [{ id: "f1", flags: ["looks like NKF4771's paper"] }, { id: "f2", flags: [] }, { id: "o1", flags: ["out flag"] }] },
  checklist: { items: [
    { label: "OR", stage: "available", present: true }, { label: "CR", stage: "available", present: true },
    { label: "Deed of Sale", stage: "available", present: false }, { label: "Seller ID", stage: "available", present: false },
    { label: "Stencil (if the car has one)", stage: "available", present: false, optional: true }, { label: "Buyer's ID", stage: "sold", present: false },
  ] },
  pending: 0,
  ...over,
});

function setup(o: { due?: string | null; attempts?: number; env?: Partial<{ url: string; secret: string }>; scanning?: boolean; car?: unknown; status?: number; throws?: Error } = {}) {
  const db = fakeDb({
    unit_workflow: [{ plate_no: "ZZT0002", docsbot_notice_due_at: o.due === undefined ? "2026-11-30T07:50:00.000Z" : o.due, docsbot_notice_attempts: o.attempts ?? 0, docsbot_notice_error: null, docsbot_notice_sent_at: null }],
    grokbot_jobs: [
      { id: "docs_scan-aaaaaaaaaa", action: "docs_scan", plate_no: "ZZT0002", created_at: "2026-11-30T07:51:00.000Z" },
      { id: "docs_scan-bbbbbbbbbb", action: "docs_scan", plate_no: "ZZT0002", created_at: "2026-11-30T07:55:00.000Z" },
      { id: "docs_scan-0000000000", action: "docs_scan", plate_no: "ZZT0002", created_at: "2026-11-29T07:00:00.000Z" }, // an older upload
    ],
  });
  const fetchMock = vi.fn(async () => { if (o.throws) throw o.throws; return new Response("ok", { status: o.status ?? 200 }); });
  const alert = vi.fn(async () => undefined);
  const deps = {
    admin: db.client, env: { url: URL_, secret: SECRET, ...o.env }, fetch: fetchMock as unknown as typeof fetch, now: () => NOW,
    loadCar: async () => (o.car === undefined ? car() : o.car) as never, isScanning: async () => !!o.scanning, alert,
  };
  return { db, deps, fetchMock, alert, wf: () => db.tables.unit_workflow[0] };
}

beforeEach(() => { process.env.APP_BASE_URL = "https://mad.dryveph.io"; });
afterEach(() => { vi.restoreAllMocks(); });

describe("the notice's contents", () => {
  it("counts the IN photos read, failed, to check and lookalikes, lists the papers, and links the unit", async () => {
    const { buildDocsBotNotice } = await import("@/lib/docs/docsbot-notice");
    const n = buildDocsBotNotice(car() as never, ["docs_scan-aaaaaaaaaa"], NOW);
    expect(n).toEqual({
      event: "docs_scan_finished", version: 1, plate: "ZZT0002", car_name: "20 Toyota Vios 1.3 E MT (ZZT0002)", unit_url: "https://mad.dryveph.io/documents/ZZT0002", stage: "in",
      photos_total: 3, photos_read: 2, photos_failed: 1, files_to_check: 1, lookalikes: 1,
      papers_missing: ["Deed of Sale", "Seller ID"], papers_found: ["OR", "CR"], scan_job_ids: ["docs_scan-aaaaaaaaaa"], finished_at: NOW.toISOString(),
    });
    // no photo links, owner names or document numbers: only counts and paper names
    expect(JSON.stringify(n)).not.toMatch(/http(?!s:\/\/mad\.dryveph\.io\/documents)|f1|NKF4771/);
  });
  it("caps the paper lists at 15", async () => {
    const { buildDocsBotNotice } = await import("@/lib/docs/docsbot-notice");
    const items = Array.from({ length: 20 }, (_, i) => ({ label: `Paper ${i}`, stage: "available", present: false }));
    expect(buildDocsBotNotice(car({ checklist: { items } }) as never, [], NOW).papers_missing).toHaveLength(15);
  });
});

describe("sending it once, when the car is finished", () => {
  it("is off without the address or the secret, and calls nothing", async () => {
    const { maybeNotifyDocsBot } = await import("@/lib/docs/docsbot-notice");
    const a = setup({ env: { url: "" } }), b = setup({ env: { secret: " " } });
    expect(await maybeNotifyDocsBot("ZZT0002", { ...a.deps, env: { url: "", secret: SECRET } })).toBe("off");
    expect(await maybeNotifyDocsBot("ZZT0002", { ...b.deps, env: { url: URL_, secret: "" } })).toBe("off");
    expect(a.fetchMock).not.toHaveBeenCalled();
  });
  it("is not due when DocsBot did not upload (or it was already sent)", async () => {
    const { maybeNotifyDocsBot } = await import("@/lib/docs/docsbot-notice");
    const s = setup({ due: null });
    expect(await maybeNotifyDocsBot("ZZT0002", s.deps)).toBe("not_due");
    expect(s.fetchMock).not.toHaveBeenCalled();
  });
  it("waits while a scan job is queued or sent, or photos are still waiting", async () => {
    const { maybeNotifyDocsBot } = await import("@/lib/docs/docsbot-notice");
    const a = setup({ scanning: true }), b = setup({ car: car({ pending: 2 }) });
    expect(await maybeNotifyDocsBot("ZZT0002", a.deps)).toBe("busy");
    expect(await maybeNotifyDocsBot("ZZT0002", b.deps)).toBe("busy");
    expect(a.fetchMock).not.toHaveBeenCalled(); expect(b.fetchMock).not.toHaveBeenCalled();
    expect(a.wf().docsbot_notice_attempts).toBe(0);
  });
  it("sends exactly once when two callers race, with the Bearer secret, and clears the due mark", async () => {
    const { maybeNotifyDocsBot } = await import("@/lib/docs/docsbot-notice");
    const s = setup();
    const results = await Promise.all([maybeNotifyDocsBot("ZZT0002", s.deps), maybeNotifyDocsBot("zzt 0002", s.deps)]);
    expect(results.sort()).toEqual(["busy", "sent"]);
    expect(s.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = s.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL_);
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" });
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ event: "docs_scan_finished", plate: "ZZT0002", scan_job_ids: ["docs_scan-aaaaaaaaaa", "docs_scan-bbbbbbbbbb"] }); // this upload's jobs only
    expect(String(init.body).length).toBeLessThan(8192);
    expect(s.wf()).toMatchObject({ docsbot_notice_due_at: null, docsbot_notice_sent_at: NOW.toISOString(), docsbot_notice_error: null });
    expect(await maybeNotifyDocsBot("ZZT0002", s.deps)).toBe("not_due"); // and never again
  });
  it("keeps it due on an error or a timeout, stores only the status, and gives up after 6 tries", async () => {
    const { maybeNotifyDocsBot, MAX_ATTEMPTS } = await import("@/lib/docs/docsbot-notice");
    const logs: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
    vi.spyOn(console, "info").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
    const s = setup({ status: 500 });
    expect(await maybeNotifyDocsBot("ZZT0002", s.deps)).toBe("failed");
    expect(s.wf()).toMatchObject({ docsbot_notice_attempts: 1, docsbot_notice_error: "DocsBot answered HTTP 500." });
    expect(s.wf().docsbot_notice_due_at).not.toBeNull();
    const t = setup({ throws: Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }) });
    expect(await maybeNotifyDocsBot("ZZT0002", t.deps)).toBe("failed");
    expect(t.wf()).toMatchObject({ docsbot_notice_error: "DocsBot did not answer within 10 seconds." });
    for (let i = 1; i < MAX_ATTEMPTS; i++) await maybeNotifyDocsBot("ZZT0002", s.deps);
    expect(s.wf()).toMatchObject({ docsbot_notice_attempts: MAX_ATTEMPTS, docsbot_notice_due_at: null, docsbot_notice_error: "DocsBot answered HTTP 500." });
    expect(s.alert).toHaveBeenCalledTimes(1);
    expect(await maybeNotifyDocsBot("ZZT0002", s.deps)).toBe("not_due"); // given up: no more tries
    // the secret and the address are never stored or logged
    const stored = JSON.stringify([s.db.tables, t.db.tables]);
    for (const text of [stored, logs.join("\n"), JSON.stringify(s.alert.mock.calls)]) { expect(text).not.toContain(SECRET); expect(text).not.toContain("docsbot.example"); }
  });
  it("gives up a car that has no folder any more, without calling", async () => {
    const { maybeNotifyDocsBot } = await import("@/lib/docs/docsbot-notice");
    const s = setup({ car: null });
    expect(await maybeNotifyDocsBot("ZZT0002", s.deps)).toBe("failed");
    expect(s.fetchMock).not.toHaveBeenCalled();
    expect(s.wf().docsbot_notice_due_at).toBeNull();
  });
  it("the 5-minute retry takes only notices due for over a minute", async () => {
    const { retryDocsBotNotices } = await import("@/lib/docs/docsbot-notice");
    const s = setup();
    s.db.tables.unit_workflow.push({ plate_no: "ZZT0001", docsbot_notice_due_at: "2026-11-30T07:59:30.000Z", docsbot_notice_attempts: 0 }); // 30 s ago: the scan may still be starting
    expect(await retryDocsBotNotices(s.deps)).toMatchObject({ sent: 1, busy: 0, failed: 0 });
    expect(s.fetchMock).toHaveBeenCalledTimes(1);
  });
});
