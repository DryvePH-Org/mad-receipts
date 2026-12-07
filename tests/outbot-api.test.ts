import { describe, expect, it, vi } from "vitest";

// Nothing here reaches Drive, the database, the grokbot or Telegram: the handlers get test doubles, and the modules the default wiring calls are mocked.
vi.mock("@/lib/soldinfo/auto", () => ({ autoSoldSheet: vi.fn(), autoSoldSheetQuietly: vi.fn() }));

import { arKey, AUTO_APPROVER, decideOut, handleOutConfirm, handleOutStatus, handleOutUpload, OUTBOT_ACTOR_ID, problemsOf, settleOut, type OutDeps, type OutState, type Thread } from "@/lib/docs/bot-out";
import type { Remembered } from "@/lib/docs/bot-hannah";
import { sessionNotRequired } from "@/proxy";

const JPEG = [0xff, 0xd8, 0xff, 0xd9];
const jpeg = (name = "id.jpg") => new File([Uint8Array.from(JPEG)], name, { type: "image/jpeg" });
const heic = () => new File([Uint8Array.from([0, 0, 0, 0x24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], "IMG_1.HEIC", { type: "application/octet-stream" });
const CONVERTED = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

const ok = { allowed: true, reason: null };
const CLEAN: OutState = { missing: [], pending: 0, failed: 0, flagged: 0, scanning: false, rule: ok, warnings: [] };
const OPEN: OutState = { missing: ["Deed of sale to the buyer"], pending: 0, failed: 0, flagged: 1, scanning: false, rule: { allowed: false, reason: "still missing: Deed of sale to the buyer; 1 paper with a warning to check.", adminOverride: true }, warnings: ["JUAN CRUZ is not the owner, the secretary, the representative or the buyer on file. Choose whose ID this is."] };

function harness(over: Partial<OutDeps> = {}) {
  const store = new Map<string, Remembered>();
  const calls = {
    uploads: [] as { plate: string; mime: string }[], scans: [] as string[], settled: [] as string[], approvals: [] as { plate: string; name: string; note: Record<string, unknown> }[],
    moved: [] as string[], soldSheet: [] as string[], told: [] as Record<string, unknown>[], logs: [] as { action: string; facts: Record<string, unknown> }[],
    threads: new Map<string, Thread>(),
  };
  let state: OutState = CLEAN;
  let approved: { at: string; byName: string | null } | null = null;
  const deps: OutDeps = {
    findCar: async (plate) => (plate === "NKF4771" || plate === "ABC1234" ? { ok: true, plate, name: `19 Toyota Vios (${plate})` } : { ok: false, message: "There is no folder in Drive for this plate yet." }),
    platesOfAr: async (ar) => (arKey(ar) === "2516" ? ["NKF4771"] : ar === "999" ? ["NKF4771", "ABC1234"] : []),
    state: async () => state,
    approvedAt: async () => approved,
    outFiles: async () => calls.uploads.length,
    upload: async (plate, file) => { calls.uploads.push({ plate, mime: file.mime }); return { id: `f-${calls.uploads.length}`, filename: `x_${calls.uploads.length}.jpg` }; },
    readerIsBot: () => true,
    scheduleOutScan: (plate) => { calls.scans.push(plate); },
    approve: async (plate, name, note) => { calls.approvals.push({ plate, name, note }); approved = { at: "2026-12-07T01:00:00Z", byName: name }; return { ok: true }; },
    moveIfReady: async (plate) => { calls.moved.push(plate); return true; },
    soldSheet: (plate) => { calls.soldSheet.push(plate); },
    thread: async (plate) => calls.threads.get(plate) ?? null,
    saveThread: async (plate, t) => { calls.threads.set(plate, { ...t, told: null }); },
    markTold: async (plate, told) => { const t = calls.threads.get(plate); if (t) calls.threads.set(plate, { ...t, told }); },
    tellBot: async (fields) => { calls.told.push(fields); },
    log: async (_plate, action, facts) => { calls.logs.push({ action, facts }); },
    notifySales: () => undefined,
    toJpeg: async () => CONVERTED,
    recall: async (route, key) => store.get(`${route}:${key}`) ?? null,
    remember: async (route, key, v) => { store.set(`${route}:${key}`, v); },
    revalidate: () => undefined,
    reportDrive: () => undefined,
    settleLater: (plate) => { calls.settled.push(plate); },
    ...over,
  };
  return { deps, calls, setState: (s: OutState) => { state = s; }, setApproved: (a: typeof approved) => { approved = a; } };
}

const BASE = "https://mad.dryveph.io";
const auth = (token: string | null = "out-secret"): Record<string, string> => (token === null ? {} : { authorization: `Bearer ${token}` });
async function read(res: Response) { return { status: res.status, json: await res.json() as Record<string, unknown> }; }
function upload(fields: Record<string, string>, files: File[], token?: string | null, key?: string) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  for (const f of files) body.append("file", f);
  return new Request(`${BASE}/api/bot/docs/out`, { method: "POST", headers: { ...auth(token), ...(key ? { "idempotency-key": key } : {}) }, body });
}
const confirm = (input: Record<string, unknown>) => new Request(`${BASE}/api/bot/docs/out/confirm`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify(input) });

process.env.OUTBOT_API_TOKEN = "out-secret";

describe("what MAD does when the OUT scan is done", () => {
  it("approves when nothing is open, waits while reading, asks when something is open, and leaves an approved car alone", () => {
    expect(decideOut(CLEAN, false)).toBe("approve");
    expect(decideOut({ ...CLEAN, pending: 1 }, false)).toBe("wait");
    expect(decideOut({ ...CLEAN, scanning: true }, false)).toBe("wait");
    expect(decideOut(OPEN, false)).toBe("ask");
    expect(decideOut(OPEN, true)).toBe("done");
  });
  it("reads an AR number by its digits", () => {
    expect(["No. 02516", "2516", "AR#2516", "ar-02516"].map(arKey)).toEqual(["2516", "2516", "2516", "2516"]);
  });
  it("says what is open, one line each", () => {
    expect(problemsOf({ ...OPEN, failed: 2 })).toEqual(["Missing: Deed of sale to the buyer.", "2 photos could not be read. Send a clearer photo.", OPEN.warnings[0]]);
    expect(problemsOf(CLEAN)).toEqual([]);
  });
  it("a clean batch from Telegram is approved by MAD, moved to Sold, and the group is told once", async () => {
    const h = harness();
    h.calls.threads.set("NKF4771", { chatRef: "chat-1/msg-9", sender: "Ana", notes: "complete", told: null });
    expect(await settleOut("NKF4771", h.deps)).toBe("approve");
    expect(h.calls.approvals).toEqual([{ plate: "NKF4771", name: AUTO_APPROVER, note: { auto: true } }]);
    expect([h.calls.moved, h.calls.soldSheet]).toEqual([["NKF4771"], ["NKF4771"]]);
    expect(h.calls.told).toHaveLength(1);
    expect(h.calls.told[0]).toMatchObject({ plate: "NKF4771", status: "approved_and_moved", chat_ref: "chat-1/msg-9", sender: "Ana", problems: [] });
    expect(String(h.calls.told[0].message)).toMatch(/approved, and the car is moved to Sold/);
    expect(await settleOut("NKF4771", h.deps)).toBe("done"); // approved: nothing more, nothing posted again
    expect(h.calls.told).toHaveLength(1);
  });
  it("a clean batch from the page is approved too, with nothing posted", async () => {
    const h = harness();
    expect(await settleOut("NKF4771", h.deps)).toBe("approve");
    expect([h.calls.approvals.length, h.calls.told.length]).toEqual([1, 0]);
  });
  it("something open: nothing is approved; the group is asked once (not again for the same problems), and only when the photos came from Telegram", async () => {
    const h = harness();
    h.setState(OPEN);
    expect(await settleOut("NKF4771", h.deps)).toBe("ask");
    expect([h.calls.approvals.length, h.calls.told.length]).toEqual([0, 0]); // the page's upload: Sales see it there
    h.calls.threads.set("NKF4771", { chatRef: "c", sender: "Ana", notes: null, told: null });
    await settleOut("NKF4771", h.deps);
    await settleOut("NKF4771", h.deps);
    expect(h.calls.told).toHaveLength(1);
    expect(h.calls.told[0]).toMatchObject({ status: "needs_confirmation", problems: problemsOf(OPEN) });
    expect(String(h.calls.told[0].message)).toContain("Reply to confirm it as it is, send a better photo, or open MAD: https://mad.dryveph.io/documents/NKF4771?tab=payments#stage-out");
    expect(h.calls.approvals).toEqual([]);
  });
});

describe("POST /api/bot/docs/out", () => {
  it("needs the token, and answers 503 when the server has none", async () => {
    expect((await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg()], "wrong"), harness().deps)).status).toBe(401);
    delete process.env.OUTBOT_API_TOKEN;
    expect((await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg()]), harness().deps)).status).toBe(503);
    process.env.OUTBOT_API_TOKEN = "out-secret";
  });
  it("files the photos (HEIC made JPEG) under the plate, remembers the Telegram thread and note, logs it and schedules ONE OUT scan", async () => {
    const h = harness();
    const r = await read(await handleOutUpload(upload({ plate: "nkf 4771", sender: "Ana", notes: "buyer ID, deed, AR", chat_ref: "chat-1/msg-9" }, [jpeg(), heic()]), h.deps));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, plate: "NKF4771", unit_url: "https://mad.dryveph.io/documents/NKF4771?tab=payments#stage-out" });
    expect(h.calls.uploads).toEqual([{ plate: "NKF4771", mime: "image/jpeg" }, { plate: "NKF4771", mime: "image/jpeg" }]);
    expect(h.calls.scans).toEqual(["NKF4771"]);
    expect(h.calls.threads.get("NKF4771")).toEqual({ chatRef: "chat-1/msg-9", sender: "Ana", notes: "buyer ID, deed, AR", told: null });
    expect(h.calls.logs).toEqual([{ action: "docs.out_bot_sent", facts: { count: 2, sender: "Ana", notes: "buyer ID, deed, AR", arNumber: null } }]);
  });
  it("finds the car by its AR number; refuses an AR that belongs to another car, one on two cars, or none", async () => {
    const h = harness();
    expect((await read(await handleOutUpload(upload({ ar_number: "No. 02516" }, [jpeg()]), h.deps))).json).toMatchObject({ ok: true, plate: "NKF4771" });
    expect(await read(await handleOutUpload(upload({ ar_number: "2516", plate: "ABC1234" }, [jpeg()]), h.deps))).toMatchObject({ status: 409, json: { error: "AR 2516 belongs to NKF4771, not ABC1234. Check the plate or the AR number." } });
    expect((await handleOutUpload(upload({ ar_number: "999" }, [jpeg()]), h.deps)).status).toBe(409);
    expect((await handleOutUpload(upload({ ar_number: "123" }, [jpeg()]), h.deps)).status).toBe(404);
    expect((await handleOutUpload(upload({}, [jpeg()]), h.deps)).status).toBe(400);
  });
  it("refuses a car with approved OUT documents, a plate with no folder, and a file that is not a photo; nothing is written", async () => {
    const h = harness();
    h.setApproved({ at: "2026-12-06T01:00:00Z", byName: "Ana" });
    expect((await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg()]), h.deps)).status).toBe(409);
    h.setApproved(null);
    expect((await handleOutUpload(upload({ plate: "ZZZ9999" }, [jpeg()]), h.deps)).status).toBe(409);
    expect((await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg(), new File(["hello"], "note.txt")]), h.deps)).status).toBe(415);
    expect([h.calls.uploads.length, h.calls.logs.length, h.calls.scans.length]).toEqual([0, 0, 0]);
  });
  it("with the picture API as the reader, the photos are read at once and settled right after", async () => {
    const h = harness({ readerIsBot: () => false });
    await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg()]), h.deps);
    expect([h.calls.scans, h.calls.settled]).toEqual([[], ["NKF4771"]]);
  });
  it("a retry with the same Idempotency-Key gets the same answer and files nothing new", async () => {
    const h = harness();
    const a = await read(await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg()], undefined, "tg-123"), h.deps));
    const b = await read(await handleOutUpload(upload({ plate: "NKF4771" }, [jpeg()], undefined, "tg-123"), h.deps));
    expect(b).toEqual(a);
    expect(h.calls.uploads).toHaveLength(1);
  });
});

describe("GET /api/bot/docs/out", () => {
  it("says what is open", async () => {
    const h = harness();
    h.setState(OPEN);
    const r = await read(await handleOutStatus(new Request(`${BASE}/api/bot/docs/out?plate=NKF4771`, { headers: auth() }), h.deps));
    expect(r.json).toMatchObject({ ok: true, plate: "NKF4771", approved: false, reading: false, missing: ["Deed of sale to the buyer"], problems: problemsOf(OPEN), can_approve_by_itself: false });
  });
});

describe("POST /api/bot/docs/out/confirm", () => {
  it("approves with what is open, naming who confirmed it in the group, and moves the car to Sold", async () => {
    const h = harness();
    h.setState(OPEN);
    await h.deps.upload("NKF4771", { bytes: CONVERTED, mime: "image/jpeg", name: "x" });
    const r = await read(await handleOutConfirm(confirm({ plate: "NKF4771", confirmed_by: "Ana", note: "the ID is the buyer's wife's, she signed for him" }), h.deps));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, moved_to_sold: true, confirmed_by: "Ana" });
    expect(h.calls.approvals).toEqual([{ plate: "NKF4771", name: "OUT bot (confirmed by Ana in Telegram)", note: { confirmedBy: "Ana", note: "the ID is the buyer's wife's, she signed for him", open: OPEN.rule.reason } }]);
  });
  it("refuses without who confirmed, with no photos, while reading, and when already approved", async () => {
    const h = harness();
    expect((await handleOutConfirm(confirm({ plate: "NKF4771" }), h.deps)).status).toBe(400);
    expect((await handleOutConfirm(confirm({ plate: "NKF4771", confirmed_by: "Ana" }), h.deps)).status).toBe(409); // no photos
    await h.deps.upload("NKF4771", { bytes: CONVERTED, mime: "image/jpeg", name: "x" });
    h.setState({ ...OPEN, pending: 1 });
    expect((await handleOutConfirm(confirm({ plate: "NKF4771", confirmed_by: "Ana" }), h.deps)).status).toBe(409);
    h.setApproved({ at: "x", byName: AUTO_APPROVER });
    expect((await handleOutConfirm(confirm({ plate: "NKF4771", confirmed_by: "Ana" }), h.deps)).status).toBe(409);
    expect(h.calls.approvals).toEqual([]);
  });
});

describe("the wiring", () => {
  it("the two routes check their own token instead of a login, and nothing around them does", () => {
    for (const p of ["/api/bot/docs/out", "/api/bot/docs/out/confirm"]) expect(sessionNotRequired(p)).toBe(true);
    for (const p of ["/api/bot/docs/out/x", "/api/bot/docs/outx"]) expect(sessionNotRequired(p)).toBe(false);
  });
  it("the actor id is the one the migration makes", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("supabase/migrations/20261207000098_out_bot.sql", "utf8")).toContain(OUTBOT_ACTOR_ID);
  });
});
