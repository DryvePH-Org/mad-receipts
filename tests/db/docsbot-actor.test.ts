import { beforeAll, describe, expect, it } from "vitest";
import { DOCSBOT_ACTOR_ID } from "@/lib/docs/bot-add";
import { createDb, type Db } from "./harness";

// The upload columns are a user id. This migration is what makes DocsBot a real one, switched off.
let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

describe("the DocsBot account", () => {
  it("is a switched-off profile with that name, and can be the actor on a car and a photo", async () => {
    const profile = await db.query<{ full_name: string; role: string; disabled: boolean }>(
      "select full_name, role, disabled from public.profiles where id = $1", [DOCSBOT_ACTOR_ID]);
    expect(profile.rows).toEqual([{ full_name: "DocsBot", role: "sales", disabled: true }]);

    await db.query(
      "insert into public.docs_units (plate_no, plate_display, source, last_change_source, created_by, updated_by) values ('ZZTDOC1', 'ZZT DOC1', 'app', 'add', $1, $1)",
      [DOCSBOT_ACTOR_ID]);
    const history = await db.query<{ actor: string; source: string; field: string }>(
      "select actor, source, field from public.docs_unit_history where plate_no = 'ZZTDOC1'");
    expect(history.rows).toEqual([{ actor: DOCSBOT_ACTOR_ID, source: "add", field: "(created)" }]);

    await db.query("insert into public.unit_folders (plate_no, plate_display) values ('ZZTDOC1', 'ZZTDOC1')");
    await db.query(
      "insert into public.folder_files (plate_no, drive_file_id, filename, source, uploaded_by) values ('ZZTDOC1', 'drv-docsbot', '20261130120000_doc1.jpg', 'upload', $1)",
      [DOCSBOT_ACTOR_ID]);
    await db.query(
      "insert into public.audit_logs (actor_id, action, entity, after) values ($1, 'docs.upload', 'unit_folder', '{\"plate\":\"ZZTDOC1\"}'::jsonb)",
      [DOCSBOT_ACTOR_ID]);
    expect((await db.query("select uploaded_by from public.folder_files where drive_file_id = 'drv-docsbot'")).rows).toEqual([{ uploaded_by: DOCSBOT_ACTOR_ID }]);
  });
});
