import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./harness";

// The OR/CR check (migration 97): an OR or CR is read by OCR ('reading'), then waits for a person ('to_check'); the person's tick and name are kept.
let db: Db;
let n = 0;
beforeAll(async () => {
  db = await createDb();
  await db.query(`insert into public.unit_folders (plate_no, plate_display, folder_id, folder_name) values ('ORCR001', 'ORCR001', 'f-orcr', 'orcr folder')`);
}, 60_000);
const insert = (cols: Record<string, string>) => {
  const all = { plate_no: "'ORCR001'", drive_file_id: `'file-${++n}'`, filename: `'IMG_${n}.jpg'`, ...cols };
  return db.query(`insert into public.folder_files (${Object.keys(all).join(", ")}) values (${Object.values(all).join(", ")}) returning *`);
};

describe("the OR/CR check columns", () => {
  it("accepts the new read states", async () => {
    await expect(insert({ read_status: "'reading'" })).resolves.toBeTruthy();
    await expect(insert({ read_status: "'to_check'" })).resolves.toBeTruthy();
  });
  it("refuses an unknown read state", async () => {
    await expect(insert({ read_status: "'bogus'" })).rejects.toThrow();
  });
  it("keeps the tick and who checked", async () => {
    const r = await insert({ copy_chosen: "'original'", read_by: "'person'", checked_at: "now()", photo_note: "'faded paper'" });
    const row = r.rows[0] as Record<string, unknown>;
    expect(row.copy_chosen).toBe("original");
    expect(row.read_by).toBe("person");
    expect(row.checked_at).toBeTruthy();
    expect(row.photo_note).toBe("faded paper");
  });
  it("refuses a wrong tick", async () => {
    await expect(insert({ copy_chosen: "'xerox'" })).rejects.toThrow();
  });
});
