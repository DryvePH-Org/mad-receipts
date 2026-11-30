import { afterEach, describe, expect, it, vi } from "vitest";
import { checkNewUnit } from "@/lib/docsbible/add-unit";
import { plateKey } from "@/lib/docsbible/normalize";
import {
  BOT_REQUIRED, DOCSBOT_ACTOR_ID, docsBotAuth, handleBotAdd, MAX_PHOTO_BYTES, MAX_REQUEST_BYTES, nextDocNo, photoError, planNewUnit, sniffImage,
  type BotAddDeps, type BotPhoto,
} from "@/lib/docs/bot-add";
import { EMPTY_DETAILS, type UnitDetails } from "@/lib/docs/details";
import { sessionNotRequired } from "@/proxy";

const jpeg = () => new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])], "a.jpg", { type: "image/jpeg" });
const png = () => new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], "a.png", { type: "image/png" });

function harness(over: Partial<BotAddDeps> = {}) {
  const calls = {
    status: 0,
    add: [] as { actor: string; second: boolean; required: typeof BOT_REQUIRED; details: { color?: string; trans?: string } }[],
    upload: [] as string[],
    notify: [] as string[],
    finish: 0,
    case: [] as string[],
    caseClass: 0,
    classification: [] as string[],
    about: [] as UnitDetails[],
    ev: 0,
  };
  const deps: BotAddDeps = {
    today: () => "2026-11-30",
    unitStatus: async () => { calls.status++; return { exists: false }; },
    addUnit: async (plate, details, actor, second, required) => {
      calls.add.push({ actor, second, required, details });
      return { ok: true, id: "unit-1", plate: plateKey(plate) };
    },
    prepareFolder: async () => ({ folderUrl: "https://drive.example/folder", filenames: [] }),
    uploadOne: async (_plate, _photo, label) => {
      calls.upload.push(label);
      return { name: `20261130120000_${label}.jpg`, driveFileId: `drv-${label}`, folderUrl: "https://drive.example/folder" };
    },
    setClassification: async (_plate, value) => { calls.classification.push(value); },
    setCase: async (_plate, value) => { calls.case.push(value); },
    setCaseClassification: async () => { calls.caseClass++; },
    finishBatch: async () => { calls.finish++; return "docs_scan-abc"; },
    notifyNewCar: (plate) => { calls.notify.push(plate); },
    revalidate: () => undefined,
    reportDrive: () => undefined,
    toJpeg: async (bytes) => bytes, // the conversion itself is tested on a real HEIC in docsbot-photo.test.ts
    evTypeOf: async () => { calls.ev++; return ""; },
    loadAbout: async () => EMPTY_DETAILS,
    saveAbout: async (_plate, details) => { calls.about.push(details); },
    ...over,
  };
  return { deps, calls };
}

async function post(fields: Record<string, string>, files: File[], deps: BotAddDeps, token = "secret") {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  for (const file of files) body.append("file", file);
  const req = new Request("https://mad.dryveph.io/api/bot/docs/add", { method: "POST", headers: { authorization: `Bearer ${token}` }, body });
  const res = await handleBotAdd(req, deps);
  return { status: res.status, json: await res.json() as Record<string, unknown> };
}

const NEW = { plate: "nkf 4771", year_model: "2019", make: "Toyota", model_variant: "Vios 1.3 E", trans: "at" };

describe("the DocsBot token", () => {
  it("is off when the variable is missing, and compares the bearer without stopping on a short guess", () => {
    expect(docsBotAuth("Bearer secret", "")).toBe("disabled");
    expect(docsBotAuth("Bearer secret", undefined)).toBe("disabled");
    expect(docsBotAuth(null, "secret")).toBe("unauthorized");
    expect(docsBotAuth("Bearer nope", "secret")).toBe("unauthorized");
    expect(docsBotAuth("bearer secret", "secret")).toBe("ok");
    expect(docsBotAuth("Bearer secret-extra", "secret")).toBe("unauthorized");
  });
});

describe("who may skip the login check", () => {
  it("lets DocsBot through and still requires a login for the staff upload", () => {
    expect(sessionNotRequired("/api/bot/docs/add")).toBe(true);
    expect(sessionNotRequired("/api/docs/add")).toBe(false);
    expect(sessionNotRequired("/api/bot/docs/add/extra")).toBe(false);
    expect(sessionNotRequired("/api/grokbot/callback")).toBe(true);
    expect(sessionNotRequired("/api/docs/scan-file/abc")).toBe(true);
  });
});

describe("the proxy does not hold DocsBot's upload", () => {
  it("skips /api/bot/ (so a body over 10 MB is not cut) and still covers every other route", async () => {
    const { config } = await import("@/proxy");
    const runs = (path: string) => config.matcher.some((m: string) => new RegExp(`^${m}$`).test(path));
    expect(runs("/api/bot/docs/add")).toBe(false);
    expect(runs("/api/docs/add")).toBe(true);
    expect(runs("/api/repairs")).toBe(true);
    expect(runs("/documents/NKF4771")).toBe(true);
  });
});

describe("photo names and checks", () => {
  it("continues doc numbers already in the folder", () => {
    expect(nextDocNo([])).toBe(1);
    expect(nextDocNo(["cr-or.jpg", "20260101120000_doc4.jpg"])).toBe(5);
    expect(nextDocNo(["20260101120000_doc2.jpg", "20260101120001_doc10.PNG"])).toBe(11);
  });
  it("accepts a real JPEG, PNG, WebP or HEIC, whatever it was labelled, and refuses the rest", () => {
    expect(photoError("image/jpeg", 4, Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    expect(photoError("image/png", 4, Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(photoError("image/webp", webp.length, webp)).toBeNull();
    expect(photoError("image/jpeg", 4, Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull(); // a PNG labelled JPEG: the bytes decide
    const heic = Uint8Array.from([0, 0, 0, 0x24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]); // ....ftypheic
    expect(photoError("application/octet-stream", heic.length, heic)).toBeNull();
    expect(sniffImage(heic)).toBe("heic");
    expect(photoError("image/heic", 4, Uint8Array.from([0, 0, 0, 0]))?.status).toBe(415);
    expect(photoError("image/jpeg", 0, Uint8Array.from([0xff, 0xd8, 0xff]))?.status).toBe(400);
    expect(photoError("image/jpeg", MAX_PHOTO_BYTES + 1, Uint8Array.from([0xff, 0xd8, 0xff]))?.status).toBe(413);
  });
});

describe("a new car's details", () => {
  it("requires the transmission and not the color; the staff form still requires the color", () => {
    const base = { make: "toyota", model_variant: "vios", year_model: "2019", color: "", trans: "AT" };
    expect(planNewUnit(base, "2026-11-30").ok).toBe(true);
    const missing = planNewUnit({ ...base, trans: "" }, "2026-11-30");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.trans).toMatch(/transmission/i);
    expect(planNewUnit({ ...base, fuel: "steam" }, "2026-11-30").ok).toBe(false);
    expect(planNewUnit({ ...base, classification: "clean" }, "2026-11-30")).toMatchObject({ ok: true, plan: { classification: "Clean" } });
    expect(planNewUnit({ ...base, classification: "nope" }, "2026-11-30").ok).toBe(false);
    expect(planNewUnit({ ...base, case_type: "CLEAN" }, "2026-11-30")).toMatchObject({ ok: true, plan: { caseType: "clean" } });
    expect(planNewUnit({ ...base, case_type: "nope" }, "2026-11-30").ok).toBe(false);
    expect(checkNewUnit({ make: "", model_variant: "", year_model: "", color: "" }, "2026-11-30").ok).toBe(false);
  });
});

describe("POST /api/bot/docs/add", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("is switched off until DOCSBOT_API_TOKEN is set, and a wrong token does no work", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "");
    const off = harness();
    const a = await post(NEW, [jpeg()], off.deps);
    expect(a.status).toBe(503);
    expect(off.calls.status).toBe(0);
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const bad = harness();
    const b = await post(NEW, [jpeg()], bad.deps, "nope");
    expect(b.status).toBe(401);
    expect(bad.calls.status).toBe(0);
  });

  it("adds a new car as DocsBot, files doc1 and doc2, and returns the scan job", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const h = harness();
    const res = await post({ ...NEW, classification: "Repo (bank)", case_type: "repo_bank" }, [jpeg(), png()], h.deps);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      ok: true, plate: "NKF4771", created: true, unit_url: "https://mad.dryveph.io/documents/NKF4771",
      folder_url: "https://drive.example/folder",
      files: [
        { name: "20261130120000_doc1.jpg", drive_file_id: "drv-doc1" },
        { name: "20261130120000_doc2.jpg", drive_file_id: "drv-doc2" },
      ],
      scan_job_id: "docs_scan-abc", details_saved: [],
    });
    expect(h.calls.add).toEqual([{ actor: DOCSBOT_ACTOR_ID, second: false, required: BOT_REQUIRED, details: expect.objectContaining({ make: "Toyota", trans: "at", color: "" }) }]);
    expect(h.calls.notify).toEqual(["NKF4771"]);
    expect(h.calls.upload).toEqual(["doc1", "doc2"]);
    expect(h.calls.classification).toEqual(["Repo (bank)"]);
    expect(h.calls.case).toEqual(["repo_bank"]);
    expect(h.calls.caseClass).toBe(0); // the classification the bot sent is kept; the case does not overwrite it
    expect(h.calls.finish).toBe(1);
  });

  it("does not require a color, and a case with no classification is written the way the car page writes it", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const h = harness();
    const res = await post({ ...NEW, case_type: "company" }, [jpeg()], h.deps);
    expect(res.status).toBe(200);
    expect(h.calls.case).toEqual(["company"]);
    expect(h.calls.caseClass).toBe(1);
    expect(h.calls.classification).toEqual([]);
  });

  it("adds photos to a plate that is already in MAD and does not write its details again", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const h = harness({
      unitStatus: async () => ({ exists: true, id: "u", name: "19 TOYOTA VIOS", arrival: "2026-01-01" }),
      prepareFolder: async () => ({ folderUrl: "https://drive.example/old", filenames: ["20260101120000_doc4.jpg"] }),
    });
    const res = await post({ plate: "NKF4771", fuel: "steam", make: "" }, [jpeg()], h.deps);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, plate: "NKF4771", created: false, scan_job_id: "docs_scan-abc" });
    expect(h.calls.add).toEqual([]);
    expect(h.calls.upload).toEqual(["doc5"]);
    expect(h.calls.notify).toEqual([]);
    expect(h.calls.classification).toEqual([]);
    expect(h.calls.case).toEqual([]);
    expect(h.calls.about).toEqual([]);
  });

  it("updates About the car on a plate that is already in MAD and leaves the other answers and the car fields", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const kept: UnitDetails = { ...EMPTY_DETAILS, spareKey: "yes", evType: "ev", isEv: true, wallCharger: "yes", batteryWhen: "May 2026", ownerNo: "1" };
    const h = harness({
      unitStatus: async () => ({ exists: true, id: "u", name: "19 TOYOTA VIOS", arrival: "2026-01-01" }),
      loadAbout: async () => kept,
      evTypeOf: async () => "ev",
    });
    const res = await post({ plate: "NKF4771", make: "HONDA", fuel: "steam", battery_when: "June 2026", spare_key: "YES" }, [jpeg()], h.deps);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ created: false, details_saved: ["spare_key", "battery_when"] });
    expect(h.calls.add).toEqual([]);
    expect(h.calls.about).toHaveLength(1);
    expect(h.calls.about[0]).toMatchObject({ spareKey: "yes", batteryWhen: "June 2026", ownerNo: "1", evType: "ev", wallCharger: "yes" });
  });

  it("refuses a bad About the car value before anything is saved", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const h = harness();
    const res = await post({ ...NEW, spare_key: "maybe", wall_charger: "yes" }, [jpeg()], h.deps);
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ fields: { spare_key: expect.stringMatching(/yes or no/) } });
    expect(h.calls.add).toEqual([]);
    expect(h.calls.about).toEqual([]);
    expect(h.calls.ev).toBe(0);
  });

  it("refuses a short plate, a missing photo, a bad photo and a missing transmission before anything is saved", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    const h = harness();
    expect((await post({ plate: "AB1" }, [jpeg()], h.deps)).status).toBe(400);
    expect((await post(NEW, [], h.deps)).json).toMatchObject({ ok: false, error: expect.stringMatching(/photo/i) });
    const fake = new File([Uint8Array.from([1, 2, 3, 4])], "a.jpg", { type: "image/jpeg" });
    expect((await post(NEW, [fake], h.deps)).status).toBe(415);
    expect((await post({ ...NEW, trans: "" }, [jpeg()], h.deps)).json).toMatchObject({ ok: false, fields: { trans: expect.any(String) } });
    expect(h.calls.add).toEqual([]);
    expect(h.calls.upload).toEqual([]);
  });

  it("keeps the photos that were filed when a later one fails, and still starts the scan", async () => {
    vi.stubEnv("DOCSBOT_API_TOKEN", "secret");
    let n = 0;
    const h = harness({
      uploadOne: async (_plate, _photo: BotPhoto, label) => {
        n++;
        if (n === 2) throw new Error("Could not reach the Apps Script.");
        return { name: `20261130120000_${label}.jpg`, driveFileId: `drv-${label}`, folderUrl: "https://drive.example/folder" };
      },
    });
    const res = await post(NEW, [jpeg(), jpeg()], h.deps);
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({
      ok: false, plate: "NKF4771", created: true, scan_job_id: "docs_scan-abc",
      files: [{ name: "20261130120000_doc1.jpg", drive_file_id: "drv-doc1" }],
    });
    expect(h.calls.finish).toBe(1);
  });
});

describe("big batches and HEIC", () => {
  it("refuses a request over the limit before reading it, and turns every photo into a JPEG before anything is saved", async () => {
    const { deps, calls } = harness();
    const huge = new Request("https://mad.test/api/bot/docs/add", { method: "POST", headers: { authorization: "Bearer secret", "content-length": String(MAX_REQUEST_BYTES + 1) }, body: "x" });
    process.env.DOCSBOT_API_TOKEN = "secret";
    expect((await handleBotAdd(huge, deps)).status).toBe(413);
    expect(calls.status).toBe(0);
    const converted: string[] = [];
    const heic = new File([Uint8Array.from([0, 0, 0, 0x24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], "IMG_1.HEIC", { type: "application/octet-stream" });
    const ok = harness({ toJpeg: async (_b, kind) => { converted.push(kind); return Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]); } });
    expect((await post(NEW, [heic, jpeg()], ok.deps)).status).toBe(200);
    expect(converted).toEqual(["heic", "jpeg"]);
    const broken = harness({ toJpeg: async () => { throw new Error("bad"); } });
    const res = await post(NEW, [jpeg()], broken.deps);
    expect(res.status).toBe(415);
    expect(broken.calls.add).toEqual([]); // nothing was written
  });
});

describe("the scan finished notice is due only when a photo was filed", () => {
  it("does not finish the batch (no scan, no notice due) when the first photo could not be filed", async () => {
    const h = harness({ uploadOne: async () => { throw new Error("Could not reach the Google Apps Script bridge."); } });
    const res = await post(NEW, [jpeg()], h.deps);
    expect(res.status).toBe(422);
    expect(h.calls.finish).toBe(0);
  });
});
