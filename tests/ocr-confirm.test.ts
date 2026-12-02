import { describe, expect, it, vi } from "vitest";
import { confirmOrcr, applyPaperValue, type ConfirmInput } from "@/lib/docs/ocr/confirm";
import { fakeDb, fileRow, folderRow } from "./fake-db";

// A person checks the details OCR read on an OR or CR. Only then do they count: empty Car Inventory boxes are filled, nothing typed is overwritten.
const ocrValues = { make: "FORD", series: "RANGER DBL 2.2L", yearModel: "2017", chassisNo: "MNCUMFF80HW000001", motorNo: "P4AT000000I", ownerName: "JUAN P DELA CRUZ" };
const crToCheck = (r: Record<string, unknown> = {}) => fileRow({ id: "cr-1", read_status: "to_check", read_by: "ocr", doc_types: ["certificate_of_registration"], doc_types_source: "manual", details: { detections: [], ocr: { layout: "cr_old", values: ocrValues, unsure: [] } }, ...r });
const car = (r: Record<string, unknown> = {}) => ({ id: "unit-1", plate_no: "ZZT4821", archived_at: null, created_at: "2026-11-01T00:00:00Z", make: "FORD", model_variant: null, year_model: "17", color: "WHITE", body_type: null, fuel: null, chassis_no: null, engine_no: null, reg_owner_name: null, or_expiry: null, ...r });
const confirmed: ConfirmInput = { values: { ...ocrValues, motorNo: "P4AT0000001" }, asPrinted: [], copy: "original" };

function setup(files: Record<string, unknown>[], units: Record<string, unknown>[] = [car()], sales: Record<string, unknown>[] = []) {
  const db = fakeDb({ unit_folders: [folderRow()], folder_files: files, docs_units: units, car_sales: sales, audit_logs: [] });
  const after = vi.fn(async (_plate: string) => undefined); // eslint-disable-line @typescript-eslint/no-unused-vars
  const soldSheet = vi.fn(async (_plate: string, _actor: string) => undefined); // eslint-disable-line @typescript-eslint/no-unused-vars
  return { db, deps: { admin: db.admin, after, soldSheet }, after, soldSheet };
}
const file = (db: ReturnType<typeof fakeDb>) => db.tables.folder_files[0];
const unitWrites = (db: ReturnType<typeof fakeDb>) => db.log.filter((l) => l.table === "docs_units");

describe("confirming an OR/CR", () => {
  it("confirms a CR and fills the empty boxes", async () => {
    const { db, deps } = setup([crToCheck()]);
    expect(await confirmOrcr("cr-1", confirmed, "user-2", deps)).toEqual({ ok: true });
    expect(file(db)).toMatchObject({ read_status: "done", read_by: "person", checked_by: "user-2", copy_chosen: "original" });
    expect(file(db).checked_at).toBeTruthy();
    const det = (file(db).details as { detections: Record<string, unknown>[] }).detections[0];
    expect(det).toMatchObject({ type: "certificate_of_registration", chassisNo: "MNCUMFF80HW000001", motorNo: "P4AT0000001", copy: "original" });
    const w = unitWrites(db);
    expect(w).toHaveLength(1);
    expect(w[0].patch).toMatchObject({ chassis_no: "MNCUMFF80HW000001", engine_no: "P4AT0000001", model_variant: "RANGER DBL 2.2L", reg_owner_name: "JUAN P DELA CRUZ", updated_by: "user-2", last_change_source: "orcr" });
    expect(w[0].patch).not.toHaveProperty("color");
    expect(w[0].patch).not.toHaveProperty("make");
    expect(w[0].patch).not.toHaveProperty("year_model");
  });

  it("refuses a missing required box", async () => {
    const { db, deps } = setup([crToCheck()]);
    const { chassisNo: _gone, ...rest } = confirmed.values; void _gone;
    const r = await confirmOrcr("cr-1", { ...confirmed, values: rest }, "user-2", deps);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.fields?.chassisNo).toBeTruthy();
    expect(file(db).read_status).toBe("to_check");
    expect(unitWrites(db)).toHaveLength(0);
  });

  it("refuses a value that breaks the format unless ticked", async () => {
    const odd = { ...confirmed, values: { ...confirmed.values, chassisNo: "MNCUMFF80HW00001" } };
    const a = setup([crToCheck()]);
    const r = await confirmOrcr("cr-1", odd, "user-2", a.deps);
    expect(r.ok === false && r.fields?.chassisNo).toBeTruthy();
    const b = setup([crToCheck()]);
    expect(await confirmOrcr("cr-1", { ...odd, asPrinted: ["chassisNo"] }, "user-2", b.deps)).toEqual({ ok: true });
    expect((file(b.db).details as { detections: Record<string, unknown>[] }).detections[0].chassisNo).toBe("MNCUMFF80HW00001");
    expect(unitWrites(b.db)[0].patch).not.toHaveProperty("chassis_no");
  });

  it("refuses a second confirm", async () => {
    const { db, deps } = setup([crToCheck({ read_status: "done", read_by: "person" })]);
    expect(await confirmOrcr("cr-1", confirmed, "user-2", deps)).toEqual({ ok: false, error: "Someone already checked this paper." });
    expect(db.log.filter((l) => l.table === "folder_files")).toHaveLength(0);
  });

  it("confirms when the car has no record", async () => {
    const { db, deps } = setup([crToCheck()], []);
    expect(await confirmOrcr("cr-1", confirmed, "user-2", deps)).toEqual({ ok: true });
    expect(unitWrites(db)).toHaveLength(0);
  });

  it("logs what the person changed", async () => {
    const { db, deps } = setup([crToCheck()]);
    await confirmOrcr("cr-1", confirmed, "user-2", deps);
    const entry = db.tables.audit_logs.find((a) => a.action === "docs.check_orcr")!;
    expect(entry.actor_id).toBe("user-2");
    expect((entry.after as { changed: unknown[] }).changed).toEqual([{ field: "motorNo", ocr: "P4AT000000I", confirmed: "P4AT0000001" }]);
  });

  it("flags a transfer CR whose new owner is not the buyer", async () => {
    const t = crToCheck({ archive: "transfer", archive_tag: "CR", stage: "transfer", doc_types: [], doc_types_source: "auto" });
    const { db, deps } = setup([t], [car()], [{ id: "sale-1", plate_no: "ZZT4821", buyer: "PEDRO SANTOS", stage: "sold", is_reference: false, sold_on: "2026-11-20" }]);
    expect(await confirmOrcr("cr-1", confirmed, "user-2", deps)).toEqual({ ok: true });
    expect(file(db).flags).toEqual(["The new owner on the CR is JUAN P DELA CRUZ, but the buyer is PEDRO SANTOS."]);
    expect(unitWrites(db)).toHaveLength(0);
  });

  const checkedOr = (r: Record<string, unknown> = {}) => fileRow({ id: "or-1", read_status: "done", read_by: "person", doc_types: ["official_receipt"], doc_types_source: "manual", details: { detections: [{ type: "official_receipt", confidence: 1, color: "COOL WHITE" }] }, ...r });
  it("writes the checked paper's value when asked", async () => {
    const { db, deps } = setup([checkedOr()]);
    await applyPaperValue("or-1", "color", "user-2", deps);
    expect(unitWrites(db)[0].patch).toMatchObject({ color: "COOL WHITE", last_change_source: "orcr", updated_by: "user-2" });
  });
  it("takes the value only from a paper a person checked", async () => {
    const { db, deps } = setup([checkedOr({ read_by: "ocr", read_status: "to_check" })]);
    await expect(applyPaperValue("or-1", "color", "user-2", deps)).rejects.toThrow("Only a checked OR or CR");
    expect(unitWrites(db)).toHaveLength(0);
  });
  it("writes nothing when Car Inventory already says the same", async () => {
    const { db, deps } = setup([checkedOr()], [car({ color: "cool white" })]);
    await expect(applyPaperValue("or-1", "color", "user-2", deps)).rejects.toThrow("already says");
    expect(unitWrites(db)).toHaveLength(0);
  });

  it("tells the team once the papers are read and checked", async () => {
    const { deps, after } = setup([crToCheck()]);
    await confirmOrcr("cr-1", confirmed, "user-2", deps);
    expect(after).toHaveBeenCalledWith("ZZT4821");
  });

  it("tells the sold sheet when the last new OR/CR of the transfer is checked", async () => {
    const t = (id: string, tag: string, status = "to_check") => crToCheck({ id, archive: "transfer", archive_tag: tag, stage: "transfer", doc_types: [], doc_types_source: "auto", read_status: status });
    const a = setup([t("cr-1", "CR"), t("or-1", "OR")]);
    await confirmOrcr("cr-1", confirmed, "user-2", a.deps);
    expect(a.soldSheet).not.toHaveBeenCalled(); // the new OR still waits to be checked
    const b = setup([t("cr-1", "CR"), t("or-1", "OR", "done")]);
    await confirmOrcr("cr-1", confirmed, "user-2", b.deps);
    expect(b.soldSheet).toHaveBeenCalledWith("ZZT4821", "user-2");
  });
});
