import { describe, expect, it, vi } from "vitest";
import { createMockDocsBridge } from "@/lib/docs/bridge";
import { readPending, resetFile, setFileTypes, setTransferTag, uploadPhoto, type DocsDeps } from "@/lib/docs/service";
import { fakeDb, fileRow, folderRow } from "./fake-db";

// An upload keeps what the uploader said the paper is. Only the OR and CR wait to be read (by OCR, then a person); nothing calls the AI.
function setup(files: Record<string, unknown>[] = []) {
  const db = fakeDb({ unit_folders: [folderRow()], folder_files: files });
  const read = vi.fn();
  const bridge = { ...createMockDocsBridge(), upload: async () => ({ id: `drive-${Math.random()}`, url: "https://drive.example.test/f" }) };
  const deps = { admin: db.admin, bridge, read } as unknown as DocsDeps;
  return { db, read, deps };
}
const photo = { plate: "ZZT4821", actor: "user-1", bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", area: "in" as const };
const saved = (db: ReturnType<typeof fakeDb>) => db.tables.folder_files.at(-1)!;

describe("an upload with what the uploader said it is", () => {
  it("saves an OR to be read", async () => {
    const { db, read, deps } = setup();
    await uploadPhoto({ ...photo, type: "official_receipt", copy: "original" }, deps);
    expect(saved(db)).toMatchObject({ read_status: "pending", doc_types: ["official_receipt"], doc_types_source: "manual", copy_chosen: "original" });
    expect(read).not.toHaveBeenCalled();
  });

  it("saves an ID as it is", async () => {
    const { db, read, deps } = setup();
    const r = await uploadPhoto({ ...photo, type: "owner_id" }, deps);
    expect(saved(db)).toMatchObject({ read_status: "done", doc_types: ["owner_id"], doc_types_source: "manual" });
    expect(r.types).toEqual(["owner_id"]);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps the photo note", async () => {
    const { db, deps } = setup();
    await uploadPhoto({ ...photo, type: "owner_id", photoNote: "Uploaded as it is: blurry" }, deps);
    expect(saved(db).photo_note).toBe("Uploaded as it is: blurry");
  });
});

describe("a photo with no type (DocsBot)", () => {
  it("waits for someone to say what it is", async () => {
    const { db, read, deps } = setup();
    await uploadPhoto({ ...photo, actor: "docsbot" }, deps);
    expect(saved(db)).toMatchObject({ read_status: "pending", doc_types: [], doc_types_source: "auto" });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("saying what a waiting photo is", () => {
  it("reads a CR picked later, and files anything else as it is", async () => {
    const { db, deps } = setup([fileRow({ id: "f1", source: "drive" }), fileRow({ id: "f2", source: "drive" })]);
    await setFileTypes("f1", ["certificate_of_registration"], "user-2", deps);
    await setFileTypes("f2", ["owner_id"], "user-2", deps);
    expect(db.tables.folder_files.find((f) => f.id === "f1")).toMatchObject({ read_status: "pending", doc_types: ["certificate_of_registration"], doc_types_source: "manual" });
    expect(db.tables.folder_files.find((f) => f.id === "f2")).toMatchObject({ read_status: "done", doc_types: ["owner_id"] });
  });

  it("does not undo a check when the type is said again", async () => {
    const { db, deps } = setup([fileRow({ id: "f3", read_status: "done", read_by: "person", doc_types: ["certificate_of_registration"], doc_types_source: "manual" })]);
    await setFileTypes("f3", ["certificate_of_registration"], "user-2", deps);
    expect(db.tables.folder_files[0].read_status).toBe("done");
  });
});

describe("reading an OR or CR again", () => {
  it("keeps what it is and sends it back to be read and checked", async () => {
    const { db, deps } = setup([fileRow({ id: "r1", read_status: "done", read_by: "person", checked_by: "user-2", checked_at: "2026-12-03T00:00:00Z", doc_types: ["official_receipt"], doc_types_source: "manual" })]);
    await resetFile("r1", "user-2", deps);
    expect(db.tables.folder_files[0]).toMatchObject({ read_status: "pending", doc_types: ["official_receipt"], doc_types_source: "manual", read_by: null, checked_by: null, checked_at: null });
  });
});

describe("a paper whose type changes is never stuck", () => {
  it("files an OR picked by mistake as the ID it is", async () => {
    const { db, deps } = setup([fileRow({ id: "m1", read_status: "to_check", read_by: "ocr", doc_types: ["official_receipt"], doc_types_source: "manual", details: { detections: [], ocr: { layout: "or_ltms", values: {}, unsure: [] } } })]);
    await setFileTypes("m1", ["owner_id"], "user-2", deps);
    const f = db.tables.folder_files[0];
    expect(f).toMatchObject({ read_status: "done", doc_types: ["owner_id"] });
    expect((f.details as Record<string, unknown>).ocr).toBeUndefined();
  });
  it("files an old photo the AI could not read once someone names it", async () => {
    const { db, deps } = setup([fileRow({ id: "m2", read_status: "failed", source: "drive" })]);
    await setFileTypes("m2", ["owner_id"], "user-2", deps);
    expect(db.tables.folder_files[0].read_status).toBe("done");
  });
  it("renames a transfer paper: a new CR is read, anything else is filed", async () => {
    const t = (id: string, tag: string, status: string) => fileRow({ id, archive: "transfer", archive_tag: tag, stage: "transfer", read_status: status });
    const { db, deps } = setup([t("t1", "CR", "to_check"), t("t2", "Other", "done")]);
    await setTransferTag("t1", "PNP clearance", deps);
    await setTransferTag("t2", "CR", deps);
    expect(db.tables.folder_files.find((f) => f.id === "t1")).toMatchObject({ archive_tag: "PNP clearance", read_status: "done" });
    expect(db.tables.folder_files.find((f) => f.id === "t2")).toMatchObject({ archive_tag: "CR", read_status: "pending" });
  });
  it("reads again only an OR or CR", async () => {
    const { deps } = setup([fileRow({ id: "m3", read_status: "done", doc_types: ["owner_id"], doc_types_source: "manual" })]);
    await expect(resetFile("m3", "user-2", deps)).rejects.toThrow("Only an OR or CR is read.");
  });
  it("puts back only the OR and CR that failed", async () => {
    const { db, deps } = setup([
      fileRow({ id: "x1", read_status: "failed", doc_types: ["certificate_of_registration"], doc_types_source: "manual" }),
      fileRow({ id: "x2", read_status: "failed", doc_types: ["owner_id"], doc_types_source: "manual" }),
    ]);
    await readPending("ZZT4821", { retryFailed: true }, deps);
    expect(db.tables.folder_files.find((f) => f.id === "x1")!.read_status).toBe("pending");
    expect(db.tables.folder_files.find((f) => f.id === "x2")!.read_status).toBe("failed");
  });
});

