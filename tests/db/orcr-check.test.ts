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

describe("photos the old reader left waiting", () => {
  it("are filed when they are a named paper other than an OR or CR, and an OR/CR or an unnamed photo still waits", async () => {
    const { readFileSync } = await import("node:fs");
    const old = await createDb({ upTo: "20261202000096_plates_without_space.sql" });
    await old.query(`insert into public.unit_folders (plate_no, plate_display, folder_id, folder_name) values ('OLD001', 'OLD001', 'f-old', 'old')`);
    const row = (id: string, cols: string, vals: string) => old.query(`insert into public.folder_files (plate_no, drive_file_id, filename, ${cols}) values ('OLD001', '${id}', '${id}.jpg', ${vals})`);
    await row("id-named", "read_status, doc_types, doc_types_source", "'pending', '{owner_id}', 'manual'");
    await row("id-failed", "read_status, doc_types, doc_types_source", "'failed', '{deed_owner_to_dealer}', 'manual'");
    await row("cr-named", "read_status, doc_types, doc_types_source", "'pending', '{certificate_of_registration}', 'manual'");
    await row("unnamed", "read_status", "'pending'");
    await row("pnp", "read_status, archive, archive_tag, stage", "'pending', 'transfer', 'PNP clearance', 'transfer'");
    await row("new-or", "read_status, archive, archive_tag, stage", "'pending', 'transfer', 'OR', 'transfer'");
    await old.exec(readFileSync("supabase/migrations/20261203000097_orcr_check.sql", "utf8"));
    const status = Object.fromEntries((await old.query<{ drive_file_id: string; read_status: string }>("select drive_file_id, read_status from public.folder_files where plate_no = 'OLD001'")).rows.map((r) => [r.drive_file_id, r.read_status]));
    expect(status).toEqual({ "id-named": "done", "id-failed": "done", "cr-named": "pending", unnamed: "pending", pnp: "done", "new-or": "pending" });
  }, 120_000);
});
