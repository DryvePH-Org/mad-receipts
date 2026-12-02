import { describe, expect, it, vi } from "vitest";
import crOld from "./fixtures/ocr/cr-old.json";
import { OcrUnavailable, type OcrLine } from "@/lib/docs/ocr/client";
import { runOcrQueue, tellUntyped, type OcrDeps } from "@/lib/docs/ocr/queue";
import { DOCSBOT_ACTOR_ID } from "@/lib/docs/bot-add";
import { fakeDb, fileRow, folderRow } from "./fake-db";

// The OCR queue reads one OR/CR at a time, then asks a person to check it. Nothing else is read.
const crPending = (r: Record<string, unknown> = {}) => fileRow({ id: "cr-1", doc_types: ["certificate_of_registration"], doc_types_source: "manual", uploaded_by: "user-1", ...r });

function setup(files: Record<string, unknown>[], lines: OcrDeps["lines"] = async () => crOld as OcrLine[]) {
  const db = fakeDb({ unit_folders: [folderRow()], folder_files: files });
  const tell = vi.fn(async (_input: unknown) => ({ sent: 1, held: 0, skipped: 0 })); // eslint-disable-line @typescript-eslint/no-unused-vars
  const linesSpy = vi.fn(lines);
  const deps: OcrDeps = { admin: db.admin, bridge: { preview: async () => ({ mimeType: "image/jpeg", base64: "AAAA" }) }, lines: linesSpy, tell, now: () => new Date("2026-12-03T02:00:00Z") };
  return { db, deps, tell, lines: linesSpy };
}
const row = (db: ReturnType<typeof fakeDb>, id: string) => db.tables.folder_files.find((f) => f.id === id)!;

describe("the OCR queue", () => {
  it("reads a waiting CR and asks the uploader to check it", async () => {
    const { db, deps, tell } = setup([crPending()]);
    expect(await runOcrQueue(deps)).toEqual({ read: 1 });
    const f = row(db, "cr-1");
    expect(f).toMatchObject({ read_status: "to_check", read_by: "ocr" });
    expect((f.details as { ocr: { layout: string; values: Record<string, string> } }).ocr).toMatchObject({ layout: "cr_old", values: { chassisNo: "MNCUMFF80HW000001" } });
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tell.mock.calls[0][0]).toMatchObject({ category: "paper_to_check", userIds: ["user-1"], dedupe: "check:cr-1" });
  });

  it("opens the form empty when OCR is unavailable", async () => {
    const { db, deps, tell } = setup([crPending()], async () => { throw new OcrUnavailable("off"); });
    await runOcrQueue(deps);
    const f = row(db, "cr-1");
    expect(f.read_status).toBe("to_check");
    expect((f.details as { ocr: Record<string, unknown> }).ocr).toMatchObject({ layout: "unknown", values: {}, unavailable: true });
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it("leaves papers that are not an OR or CR", async () => {
    const { db, deps, lines } = setup([fileRow({ id: "x-1" }), fileRow({ id: "x-2", doc_types: ["owner_id"], doc_types_source: "manual" })]);
    expect(await runOcrQueue(deps)).toEqual({ read: 0 });
    expect(lines).not.toHaveBeenCalled();
    expect(row(db, "x-1").read_status).toBe("pending");
  });

  it("reads a new CR back from the transfer", async () => {
    const { db, deps } = setup([fileRow({ id: "t-1", archive: "transfer", archive_tag: "CR", stage: "transfer" })]);
    expect(await runOcrQueue(deps)).toEqual({ read: 1 });
    expect(row(db, "t-1").read_status).toBe("to_check");
  });

  it("finds a CR behind many photos nobody named yet", async () => {
    const unnamed = Array.from({ length: 150 }, (_, i) => fileRow({ id: `u-${i}`, source: "drive", created_at: `2026-11-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z` }));
    const { db, deps } = setup([...unnamed, crPending({ created_at: "2026-12-02T00:00:00Z" })]);
    expect(await runOcrQueue(deps)).toEqual({ read: 1 });
    expect(row(db, "cr-1").read_status).toBe("to_check");
  });

  it("does not overwrite a paper whose type changed while it was read", async () => {
    const { db, deps } = setup([crPending()], async () => { Object.assign(row(db, "cr-1"), { read_status: "done", doc_types: ["owner_id"] }); return crOld as OcrLine[]; });
    await runOcrQueue(deps);
    expect(row(db, "cr-1").read_status).toBe("done");
  });

  it("does not read a photo another run already claimed", async () => {
    const { db, deps, lines } = setup([crPending()]);
    const from = (deps.admin as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from;
    let first = true;
    deps.admin = { from: (t: string) => {
      const q = from(t);
      if (t === "folder_files") {
        const update = q.update;
        q.update = (p: unknown) => { if (first && (p as { read_status?: string }).read_status === "reading") { first = false; Object.assign(row(db, "cr-1"), { read_status: "reading", read_at: "2026-12-03T01:59:00Z" }); } return update(p); };
      }
      return q;
    } } as never;
    expect(await runOcrQueue(deps)).toEqual({ read: 0 });
    expect(lines).not.toHaveBeenCalled();
  });

  it("puts back a stuck photo", async () => {
    const { db, deps } = setup([crPending({ read_status: "reading", read_at: "2026-12-03T01:49:00Z" })]);
    expect(await runOcrQueue(deps)).toEqual({ read: 1 });
    expect(row(db, "cr-1").read_status).toBe("to_check");
  });

  it("tells Buying and Documentation for a DocsBot photo", async () => {
    const { deps, tell } = setup([crPending({ uploaded_by: DOCSBOT_ACTOR_ID })]);
    await runOcrQueue(deps);
    expect(tell.mock.calls[0][0]).not.toHaveProperty("userIds");
  });
});

describe("photos nobody has said anything about", () => {
  it("tells Buying and Documentation about papers with no type", async () => {
    const { db, tell } = setup([fileRow({ id: "u-1", source: "drive" }), fileRow({ id: "u-2", source: "drive" }), crPending({ id: "c-9" })]);
    await tellUntyped(db.admin, "ZZT4821", tell, "2026-12-03");
    expect(tell).toHaveBeenCalledTimes(1);
    const msg = (tell.mock.calls[0] as unknown as [{ category: string; dedupe: string; text: string; userIds?: string[] }])[0];
    expect(msg).toMatchObject({ category: "paper_to_check", dedupe: "pick:ZZT4821:2026-12-03" });
    expect(msg.userIds).toBeUndefined();
    expect(msg.text).toContain("2 new");
  });
  it("says nothing when every paper has a type", async () => {
    const { db, tell } = setup([crPending()]);
    await tellUntyped(db.admin, "ZZT4821", tell, "2026-12-03");
    expect(tell).not.toHaveBeenCalled();
  });
});
