import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Nothing here reaches Drive, the database or the SOLD INFORMATION sheet: the handlers get test doubles, and the modules the default wiring calls are mocked.
const sold = vi.hoisted(() => ({ autoSoldSheet: vi.fn(), autoSoldSheetQuietly: vi.fn() }));
vi.mock("@/lib/soldinfo/auto", () => sold);
const wired = vi.hoisted(() => ({ uploadArchive: vi.fn(), handoffUnit: vi.fn(), recordHandoff: vi.fn(), scheduleScan: vi.fn() }));
vi.mock("@/lib/docs/archive", async (orig) => ({ ...(await orig<object>()), uploadArchive: wired.uploadArchive }));
vi.mock("@/lib/docs/workflow", async (orig) => ({ ...(await orig<object>()), handoffUnit: wired.handoffUnit }));
vi.mock("@/lib/docsbible/sync", async (orig) => ({ ...(await orig<object>()), recordHandoff: wired.recordHandoff }));
vi.mock("@/lib/docs/bot-scan", async (orig) => ({ ...(await orig<object>()), scheduleScan: wired.scheduleScan }));

import {
  defaultHannahDeps, handleBotHandoff, handleBotLookup, handleBotTransfer, HANDOFF_MESSAGE, HANNAHBOT_ACTOR_ID, MAX_FILE_BYTES,
  type HannahCar, type HannahDeps, type Remembered, type TransferFile,
} from "@/lib/docs/bot-hannah";
import { MAX_PHOTO_BYTES } from "@/lib/docs/bot-add";
import type { HandoffInfo } from "@/lib/transfers/handoff";
import { sessionNotRequired } from "@/proxy";

const JPEG = [0xff, 0xd8, 0xff, 0xd9];
const jpeg = (name = "cr.jpg") => new File([Uint8Array.from(JPEG)], name, { type: "image/jpeg" });
const pdf = () => new File([new TextEncoder().encode("%PDF-1.4\n%%EOF")], "deed.pdf", { type: "application/pdf" });
const heic = () => new File([Uint8Array.from([0, 0, 0, 0x24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], "or.heic", { type: "application/octet-stream" });
const CONVERTED = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

const LINKED: HannahCar = { unitId: "unit-1", name: "19 Toyota Vios 1.3 E (NKF4771)", folder: { linked: true, location: "sold", folderUrl: "https://drive.example/folder" } };

function harness(over: Partial<HannahDeps> = {}) {
  const store = new Map<string, Remembered>();
  const calls = {
    uploads: [] as { plate: string; mime: string; name: string; tag: string; bytes: Uint8Array }[],
    scans: [] as string[],
    converted: 0,
    handoffs: [] as { plate: string; note: string; confirm: boolean; checked: string[] | undefined }[],
    recorded: [] as string[],
    store,
  };
  let hand: HandoffInfo | null = null;
  const deps: HannahDeps = {
    findCar: async (plate) => (plate === "NKF4771" ? LINKED : null),
    isSold: async () => true,
    handoff: async () => hand,
    handoffRule: async () => (hand?.handedOffAt && !hand.backAt ? { allowed: false, reason: "Already with Jepthee Ramos." } : { allowed: true, reason: null }),
    receiver: async () => "Jepthee Ramos",
    transferFiles: async () => [] as TransferFile[],
    transferApprovedAt: async () => null,
    scanning: async () => false,
    upload: async (plate, file, tag) => {
      calls.uploads.push({ plate, mime: file.mime, name: file.name, tag, bytes: file.bytes });
      const n = calls.uploads.length;
      return { id: `ff-${n}`, filename: `NEWOWNER_20261203011200_${tag}_file${n}.${file.mime === "application/pdf" ? "pdf" : "jpg"}` };
    },
    driveIdOf: async (id) => `drv-${id}`,
    readerIsBot: () => true,
    scheduleTransferScan: (plate) => { calls.scans.push(plate); },
    handoffUnit: async (plate, note, confirm, checked) => {
      calls.handoffs.push({ plate, note, confirm, checked });
      hand = { transferId: "t-1", plate, stage: "in_process", note: note || null, checked: checked ?? [], lastRemindedAt: null, handedOffAt: "2026-12-03T01:15:00.000Z", backAt: null, releasedOn: null, deliveredOn: null };
      return { ok: true };
    },
    recordHandoff: async (plate) => { calls.recorded.push(plate); },
    toJpeg: async () => { calls.converted++; return CONVERTED; },
    recall: async (route, key) => store.get(`${route}:${key}`) ?? null,
    remember: async (route, key, v) => { store.set(`${route}:${key}`, v); },
    revalidate: () => undefined,
    reportDrive: () => undefined,
    ...over,
  };
  return { deps, calls, setHand: (h: HandoffInfo | null) => { hand = h; } };
}

const URL_BASE = "https://mad.dryveph.io";
async function read(res: Response) { return { status: res.status, json: await res.json() as Record<string, unknown>, headers: res.headers }; }

function transferRequest(fields: Record<string, string>, files: File[], opts: { token?: string | null; key?: string } = {}) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  for (const f of files) body.append("file", f);
  const headers: Record<string, string> = {};
  if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? "secret"}`;
  if (opts.key) headers["idempotency-key"] = opts.key;
  return new Request(`${URL_BASE}/api/bot/docs/transfer`, { method: "POST", headers, body });
}
function handoffRequest(input: unknown, opts: { token?: string | null; key?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? "secret"}`;
  if (opts.key) headers["idempotency-key"] = opts.key;
  return new Request(`${URL_BASE}/api/bot/docs/handoff`, { method: "POST", headers, body: JSON.stringify(input) });
}
const lookupRequest = (plate: string, token: string | null = "secret") =>
  new Request(`${URL_BASE}/api/bot/docs/car?plate=${encodeURIComponent(plate)}`, { headers: token === null ? {} : { authorization: `Bearer ${token}` } });

beforeEach(() => {
  vi.stubEnv("HANNAHBOT_API_TOKEN", "secret");
  vi.stubEnv("APP_URL", "");
  vi.stubEnv("APP_BASE_URL", "");
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("the Hannah bot token", () => {
  it("switches all three routes off when unset, and a missing or wrong token does no work", async () => {
    const h = harness();
    vi.stubEnv("HANNAHBOT_API_TOKEN", "  ");
    for (const res of [await handleBotLookup(lookupRequest("NKF4771"), h.deps), await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()]), h.deps), await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), h.deps)]) {
      expect(await read(res)).toMatchObject({ status: 503, json: { ok: false, error: "Hannah bot is not set up on this server." } });
    }
    vi.stubEnv("HANNAHBOT_API_TOKEN", "secret");
    for (const token of [null, "nope", "secret-extra"]) {
      expect((await read(await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()], { token }), h.deps))).status).toBe(401);
      expect((await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }, { token }), h.deps))).json).toEqual({ ok: false, error: "The Hannah bot token was missing or wrong." });
      expect((await read(await handleBotLookup(lookupRequest("NKF4771", token), h.deps))).status).toBe(401);
    }
    expect(h.calls.uploads).toEqual([]);
    expect(h.calls.handoffs).toEqual([]);
  });
  it("does not take DocsBot's token", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "docsbot");
    expect((await handleBotLookup(lookupRequest("NKF4771", "docsbot"), harness().deps)).status).toBe(401);
  });
});

describe("who may skip the login check", () => {
  it("lets the three exact Hannah bot paths through and nothing next to them", async () => {
    for (const p of ["/api/bot/docs/car", "/api/bot/docs/transfer", "/api/bot/docs/handoff"]) expect(sessionNotRequired(p)).toBe(true);
    for (const p of ["/api/bot/docs/transfer/extra", "/api/bot/docs/handoff/x", "/api/bot/docs", "/api/docs/archive"]) expect(sessionNotRequired(p)).toBe(false);
    const { config } = await import("@/proxy");
    const runs = (path: string) => config.matcher.some((m: string) => new RegExp(`^${m}$`).test(path));
    expect(runs("/api/bot/docs/transfer")).toBe(false); // a body over 10 MB is not cut by the proxy
  });
});

describe("GET /api/bot/docs/car", () => {
  it("refuses a short plate and answers 404 for a plate not in MAD", async () => {
    const h = harness();
    expect((await read(await handleBotLookup(lookupRequest("NK1"), h.deps))).status).toBe(400);
    expect(await read(await handleBotLookup(lookupRequest("ZZZ9999"), h.deps))).toMatchObject({ status: 404, json: { ok: false, plate: "ZZZ9999" } });
  });

  it("normalises the plate and links to the papers-back panel, not #transfer", async () => {
    const files: TransferFile[] = [
      { id: "f1", filename: "NEWOWNER_1_CR_cr.jpg", archive_tag: "CR", read_status: "done", created_at: "2026-12-01T00:00:00Z" },
      { id: "f2", filename: "NEWOWNER_2_Other_x.jpg", archive_tag: "Other", read_status: "pending", created_at: "2026-12-01T00:01:00Z" },
    ];
    const h = harness({ transferFiles: async () => files });
    const { status, json } = await read(await handleBotLookup(lookupRequest("nkf 4771"), h.deps));
    expect(status).toBe(200);
    expect(json).toMatchObject({
      ok: true, plate: "NKF4771", unit_id: "unit-1", name: LINKED.name, sold: true, recipient: "Jepthee Ramos",
      sale_url: "https://mad.dryveph.io/documents/NKF4771?tab=sale",
      handoff_url: "https://mad.dryveph.io/documents/NKF4771?tab=sale#handoff",
      transfer_url: "https://mad.dryveph.io/documents/NKF4771?tab=sale#stage-transfer",
      unit_url: "https://mad.dryveph.io/documents/NKF4771?tab=sale",
      folder: { linked: true, location: "sold", folder_url: "https://drive.example/folder" },
      handoff: { next: "out", handed_off_at: null, can_handoff: true, cannot_handoff_reason: null },
      papers_back: { have: 1, total: 4, pending: 1, failed: 0, approved: false, files: [{ id: "f1", tag: "CR", read_status: "done" }, { id: "f2", tag: "Other" }] },
    });
    expect(JSON.stringify(json)).not.toContain("#transfer\"");
  });

  it("says why the handoff cannot be pressed, with the button's rule", async () => {
    const h = harness({ handoffRule: async () => ({ allowed: false, reason: "Move the folder to Sold first." }), isSold: async () => false, findCar: async () => ({ ...LINKED, unitId: null, folder: { ...LINKED.folder!, location: "available" } }) });
    const { json } = await read(await handleBotLookup(lookupRequest("NKF4771"), h.deps));
    expect(json).toMatchObject({ unit_id: null, sold: false, handoff: { can_handoff: false, cannot_handoff_reason: "Move the folder to Sold first." } });
  });
});

describe("POST /api/bot/docs/transfer", () => {
  it("files two photos as papers back from the transfer under the Hannah actor and starts one transfer scan", async () => {
    const h = harness();
    const { status, json } = await read(await handleBotTransfer(transferRequest({ plate: "nkf-4771" }, [jpeg("cr.jpg"), jpeg("or.jpg")]), h.deps));
    expect(status).toBe(200);
    expect(h.calls.uploads.map((u) => ({ plate: u.plate, tag: u.tag, mime: u.mime, name: u.name }))).toEqual([
      { plate: "NKF4771", tag: "Other", mime: "image/jpeg", name: "cr.jpg" },
      { plate: "NKF4771", tag: "Other", mime: "image/jpeg", name: "or.jpg" },
    ]);
    expect(h.calls.scans).toEqual(["NKF4771"]);
    expect(json).toMatchObject({
      ok: true, plate: "NKF4771", unit_id: "unit-1", folder_url: "https://drive.example/folder",
      files: [{ id: "ff-1", name: "NEWOWNER_20261203011200_Other_file1.jpg", tag: "Other", drive_file_id: "drv-ff-1" }, { id: "ff-2" }],
    });
    expect(String(json.unit_url)).toMatch(/\?tab=sale#stage-transfer$/);
    expect(sold.autoSoldSheet).not.toHaveBeenCalled();
    expect(sold.autoSoldSheetQuietly).not.toHaveBeenCalled();
  });

  it("does not start the scan when the picture API is the reader", async () => {
    const h = harness({ readerIsBot: () => false });
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()]), h.deps)).status).toBe(200);
    expect(h.calls.scans).toEqual([]);
  });

  it("takes a tag for the whole request, passes a PDF through, and converts a HEIC labelled as a plain file", async () => {
    const h = harness();
    const { status } = await read(await handleBotTransfer(transferRequest({ plate: "NKF4771", tag: "CR" }, [pdf(), heic()]), h.deps));
    expect(status).toBe(200);
    expect(h.calls.uploads.map((u) => [u.tag, u.mime])).toEqual([["CR", "application/pdf"], ["CR", "image/jpeg"]]);
    expect(h.calls.uploads[0].bytes[0]).toBe(0x25);
    expect(h.calls.uploads[1].bytes).toEqual(CONVERTED);
    expect(h.calls.converted).toBe(1);
  });

  it("refuses bad requests before anything is written", async () => {
    const h = harness({ findCar: async (p) => (p === "NKF4771" ? LINKED : p === "ABC1234" ? { ...LINKED, folder: { linked: false, location: "available", folderUrl: null } } : null) });
    const cases: [Request, number][] = [
      [transferRequest({ plate: "NK1" }, [jpeg()]), 400],
      [transferRequest({ plate: "ZZZ9999" }, [jpeg()]), 404],
      [transferRequest({ plate: "ABC1234" }, [jpeg()]), 409],
      [transferRequest({ plate: "NKF4771" }, Array.from({ length: 21 }, () => jpeg())), 400],
      [transferRequest({ plate: "NKF4771" }, []), 400],
      [transferRequest({ plate: "NKF4771", tag: "Deed" }, [jpeg()]), 400],
      [transferRequest({ plate: "NKF4771" }, [new File(["hello"], "note.txt", { type: "text/plain" })]), 415],
      [transferRequest({ plate: "NKF4771" }, [jpeg(), new File([], "empty.jpg", { type: "image/jpeg" })]), 400],
      [transferRequest({ plate: "NKF4771" }, [jpeg()], { key: "has space" }), 400],
    ];
    for (const [req, want] of cases) expect((await handleBotTransfer(req, h.deps)).status).toBe(want);
    const unlinked = await read(await handleBotTransfer(transferRequest({ plate: "ABC1234" }, [jpeg()]), h.deps));
    expect(unlinked.json.error).toBe("This car has no document folder linked yet. Link its folder in Documents first.");
    expect(h.calls.uploads).toEqual([]);
    expect(h.calls.scans).toEqual([]);
  });

  it("refuses a part over 30 MB, and a file still over 8 MB after conversion", async () => {
    const big = new Uint8Array(MAX_PHOTO_BYTES + 1); big.set(JPEG);
    const h = harness();
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [new File([big], "big.jpg", { type: "image/jpeg" })]), h.deps)).status).toBe(413);
    const fat = harness({ toJpeg: async () => new Uint8Array(MAX_FILE_BYTES + 1) });
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()]), fat.deps)).status).toBe(413);
    const fatPdf = new Uint8Array(MAX_FILE_BYTES + 1); fatPdf.set(new TextEncoder().encode("%PDF-"));
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [new File([fatPdf], "a.pdf")]), h.deps)).status).toBe(413);
    expect(h.calls.uploads).toEqual([]);
    expect(fat.calls.uploads).toEqual([]);
  });

  it("refuses a photo that cannot be opened", async () => {
    const h = harness({ toJpeg: async () => { throw new Error("bad"); } });
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()]), h.deps)).status).toBe(415);
    expect(h.calls.uploads).toEqual([]);
  });

  it("answers 422 with the files already filed when a later one fails, and still starts the scan for them", async () => {
    const base = harness();
    let n = 0;
    const h = harness({ upload: async (plate, file, tag) => { n++; if (n === 2) throw new Error("Drive said no"); return base.deps.upload(plate, file, tag); } });
    const { status, json } = await read(await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg("a.jpg"), jpeg("b.jpg")]), h.deps));
    expect(status).toBe(422);
    expect(json).toMatchObject({ ok: false, plate: "NKF4771", files: [{ id: "ff-1" }] });
    expect((json.files as unknown[]).length).toBe(1);
    expect(String(json.unit_url)).toMatch(/#stage-transfer$/);
    expect(h.calls.scans).toEqual(["NKF4771"]);
  });

  it("replays a finished request with the same Idempotency-Key and refuses the key for another plate", async () => {
    const h = harness({ findCar: async (p) => (p === "NKF4771" || p === "ABC1234" ? LINKED : null) });
    const first = await read(await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg(), jpeg()], { key: "tg-msg-42" }), h.deps));
    const again = await read(await handleBotTransfer(transferRequest({ plate: "NKF 4771" }, [jpeg(), jpeg()], { key: "tg-msg-42" }), h.deps));
    expect(again).toMatchObject({ status: 200, json: first.json });
    expect(h.calls.uploads.length).toBe(2);
    expect(h.calls.scans.length).toBe(1);
    const other = await read(await handleBotTransfer(transferRequest({ plate: "ABC1234" }, [jpeg()], { key: "tg-msg-42" }), h.deps));
    expect(other.status).toBe(409);
    expect(h.calls.uploads.length).toBe(2);
  });

  it("does not remember a request that failed before anything was written", async () => {
    const h = harness();
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [new File(["x"], "x.txt")], { key: "k1" }), h.deps)).status).toBe(415);
    expect(h.calls.store.size).toBe(0);
    expect((await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()], { key: "k1" }), h.deps)).status).toBe(200);
  });
});

describe("POST /api/bot/docs/handoff", () => {
  it("hands off like the button: handoffUnit, the register note, the same message, and the deep link to the card", async () => {
    const h = harness();
    const { status, json } = await read(await handleBotHandoff(handoffRequest({ plate: "nkf 4771", note: "  With the OR and CR  ", checked: ["or", "cr"] }), h.deps));
    expect(status).toBe(200);
    expect(h.calls.handoffs).toEqual([{ plate: "NKF4771", note: "With the OR and CR", confirm: false, checked: ["or", "cr"] }]);
    expect(h.calls.recorded).toEqual(["NKF4771"]);
    expect(json).toMatchObject({
      ok: true, plate: "NKF4771", unit_id: "unit-1", recipient: "Jepthee Ramos", handed_off_at: "2026-12-03T01:15:00.000Z", note: "With the OR and CR",
      message: HANDOFF_MESSAGE, register_recorded: true,
      unit_url: "https://mad.dryveph.io/documents/NKF4771?tab=sale#handoff",
      transfer_url: "https://mad.dryveph.io/documents/NKF4771?tab=sale#stage-transfer",
    });
    expect(sold.autoSoldSheet).not.toHaveBeenCalled();
    expect(sold.autoSoldSheetQuietly).not.toHaveBeenCalled();
  });

  it("leaves the ticks to handoffUnit when none are sent", async () => {
    const h = harness();
    await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), h.deps);
    expect(h.calls.handoffs[0]).toEqual({ plate: "NKF4771", note: "", confirm: false, checked: undefined });
  });

  it("keeps the handoff when the register note fails, and says so", async () => {
    const h = harness({ recordHandoff: async () => { throw new Error("db down"); } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { status, json } = await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), h.deps));
    expect(status).toBe(200);
    expect(json.register_recorded).toBe(false);
    warn.mockRestore();
  });

  it("refuses an unknown plate, a car that is not sold, and a second handoff while the papers are out", async () => {
    const h = harness();
    expect((await handleBotHandoff(handoffRequest({ plate: "ZZZ9999" }), h.deps)).status).toBe(404);
    expect((await handleBotHandoff(handoffRequest({ plate: "NK1" }), h.deps)).status).toBe(400);
    expect((await handleBotHandoff(handoffRequest({ plate: "NKF4771", note: "x".repeat(301) }), h.deps)).status).toBe(400);
    expect((await handleBotHandoff(new Request(`${URL_BASE}/api/bot/docs/handoff`, { method: "POST", headers: { authorization: "Bearer secret" }, body: "{not json" }), h.deps)).status).toBe(400);

    const notSold = harness({ handoffRule: async () => ({ allowed: false, reason: "Mark the car as Sold first." }) });
    expect(await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), notSold.deps))).toMatchObject({ status: 409, json: { ok: false, error: "Mark the car as Sold first." } });
    expect(notSold.calls.handoffs).toEqual([]);

    expect((await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), h.deps)).status).toBe(200);
    const second = await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), h.deps));
    expect(second).toMatchObject({ status: 409, json: { ok: false, error: "Already with Jepthee Ramos." } });
    expect(h.calls.handoffs.length).toBe(1);
    expect(h.calls.recorded.length).toBe(1);
  });

  it("asks to confirm when papers are missing or not ticked, and goes ahead with confirm_incomplete", async () => {
    const missing = ["Missing: Official Receipt", "Not ticked: Certificate of Registration"];
    const h = harness();
    const inner = h.deps.handoffUnit;
    h.deps.handoffUnit = async (plate, note, confirm, checked) => (confirm ? inner(plate, note, confirm, checked) : { ok: false, needsConfirm: true, missing });
    const ask = await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771", checked: ["or"] }), h.deps));
    expect(ask).toMatchObject({ status: 409, json: { ok: false, error: "Hand off with things still open?", needs_confirm: true, missing } });
    expect(h.calls.recorded).toEqual([]);
    const yes = await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771", checked: ["or"], confirm_incomplete: true }), h.deps));
    expect(yes.status).toBe(200);
    expect(h.calls.handoffs).toEqual([{ plate: "NKF4771", note: "", confirm: true, checked: ["or"] }]);
  });

  it("replays a successful handoff for the same Idempotency-Key, and the domain check still stops a new key", async () => {
    const h = harness();
    const first = await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }, { key: "hand-1" }), h.deps));
    const again = await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }, { key: "hand-1" }), h.deps));
    expect(again).toMatchObject({ status: 200, json: first.json });
    expect((await handleBotHandoff(handoffRequest({ plate: "NKF4771" }, { key: "hand-2" }), h.deps)).status).toBe(409);
    expect(h.calls.handoffs.length).toBe(1);
  });

  it("answers 422, not 5xx, when the database fails", async () => {
    const h = harness({ handoffUnit: async () => { throw new Error("Could not save: boom"); } });
    expect(await read(await handleBotHandoff(handoffRequest({ plate: "NKF4771" }), h.deps))).toMatchObject({ status: 422, json: { ok: false, error: "Could not save: boom" } });
  });
});

describe("the concurrency limit", () => {
  it("lets two requests run at once and answers the third 429 with Retry-After", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slow = harness({ findCar: async (p) => { await gate; return p === "NKF4771" ? LINKED : null; } });
    const a = handleBotLookup(lookupRequest("NKF4771"), slow.deps);
    const b = handleBotHandoff(handoffRequest({ plate: "NKF4771" }), slow.deps);
    await new Promise((r) => setTimeout(r, 10));
    const c = await handleBotTransfer(transferRequest({ plate: "NKF4771" }, [jpeg()]), harness().deps);
    expect(c.status).toBe(429);
    expect(c.headers.get("retry-after")).toBe("30");
    release();
    expect((await a).status).toBe(200);
    expect((await b).status).toBe(200);
  });
});

describe("the default wiring", () => {
  it("files under the Hannah actor with kind transfer, hands off and records as Hannah, and schedules the transfer scanner", async () => {
    const d = defaultHannahDeps();
    wired.uploadArchive.mockResolvedValue({ id: "x", filename: "NEWOWNER_x.jpg" });
    await d.upload("NKF4771", { bytes: Uint8Array.from(JPEG), mime: "image/jpeg", name: "cr.jpg" }, "Other");
    expect(wired.uploadArchive).toHaveBeenCalledWith(expect.objectContaining({ plate: "NKF4771", actor: HANNAHBOT_ACTOR_ID, kind: "transfer", tag: "Other", mime: "image/jpeg", name: "cr.jpg" }));
    wired.handoffUnit.mockResolvedValue({ ok: true });
    await d.handoffUnit("NKF4771", "note", true, ["or"]);
    expect(wired.handoffUnit).toHaveBeenCalledWith("NKF4771", "note", HANNAHBOT_ACTOR_ID, true, undefined, ["or"]);
    wired.recordHandoff.mockResolvedValue(undefined);
    await d.recordHandoff("NKF4771");
    expect(wired.recordHandoff).toHaveBeenCalledWith("NKF4771", "submitted", HANNAHBOT_ACTOR_ID);
    d.scheduleTransferScan("NKF4771");
    expect(wired.scheduleScan).toHaveBeenCalledWith("NKF4771", 25_000, undefined, "transfer");
  });

  it("never reaches for the SOLD INFORMATION sheet", () => {
    const src = readFileSync("src/lib/docs/bot-hannah.ts", "utf8");
    expect(src).not.toMatch(/import[^;]*(soldinfo|autoSoldSheet|enqueueJob|sheets)/);
    for (const route of ["car", "transfer", "handoff"]) expect(readFileSync(`src/app/api/bot/docs/${route}/route.ts`, "utf8")).not.toMatch(/soldinfo|autoSoldSheet/);
  });
});
