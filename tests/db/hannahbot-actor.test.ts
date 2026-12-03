import { beforeAll, describe, expect, it } from "vitest";
import { HANNAHBOT_ACTOR_ID } from "@/lib/docs/bot-hannah";
import { createDb, type Db } from "./harness";

// The upload, audit and handoff columns are a user id. This migration is what makes the Hannah bot a real one, switched off.
let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

describe("the Hannah bot account", () => {
  it("is a switched-off Documentation profile named Grokbot for Hannah, and can be the actor on a paper, the audit and a handoff", async () => {
    const profile = await db.query<{ full_name: string; role: string; disabled: boolean }>(
      "select full_name, role, disabled from public.profiles where id = $1", [HANNAHBOT_ACTOR_ID]);
    expect(profile.rows).toEqual([{ full_name: "Grokbot for Hannah", role: "documentation", disabled: true }]);
    expect((await db.query("select email from auth.users where id = $1", [HANNAHBOT_ACTOR_ID])).rows).toEqual([{ email: "hannahbot@users.mad.invalid" }]);

    await db.query("insert into public.unit_folders (plate_no, plate_display) values ('ZZTHAN1', 'ZZTHAN1')");
    await db.query(
      "insert into public.folder_files (plate_no, drive_file_id, filename, source, uploaded_by, archive, archive_tag, stage) values ('ZZTHAN1', 'drv-hannah', 'NEWOWNER_20261203011200_Other_cr.jpg', 'upload', $1, 'transfer', 'Other', 'transfer')",
      [HANNAHBOT_ACTOR_ID]);
    await db.query(
      "insert into public.audit_logs (actor_id, action, entity, after) values ($1, 'docs.transfer_paper_add', 'unit_folder', '{\"plate\":\"ZZTHAN1\"}'::jsonb)",
      [HANNAHBOT_ACTOR_ID]);
    await db.query(
      "insert into public.docs_handoff_events (plate_no, event, event_date, person, original_text, source, created_by) values ('ZZTHAN1', 'submitted', '2026-12-03', 'JEP', 'SUBMITTED TO JEP', 'app', $1)",
      [HANNAHBOT_ACTOR_ID]);
    expect((await db.query("select uploaded_by from public.folder_files where drive_file_id = 'drv-hannah'")).rows).toEqual([{ uploaded_by: HANNAHBOT_ACTOR_ID }]);
  });

  it("re-running the migration changes nothing", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("supabase/migrations/20261203000097_hannahbot.sql", "utf8");
    await db.exec(sql);
    expect((await db.query("select count(*)::int as n from public.profiles where id = $1", [HANNAHBOT_ACTOR_ID])).rows).toEqual([{ n: 1 }]);
  });

  it("keeps a finished answer per route and key", async () => {
    await db.query("insert into public.hannahbot_idempotency (route, key, plate_no, status, body) values ('transfer', 'k1', 'ZZTHAN1', 200, '{\"ok\":true}'::jsonb)");
    await expect(db.query("insert into public.hannahbot_idempotency (route, key, plate_no, status, body) values ('transfer', 'k1', 'ZZTHAN1', 200, '{}'::jsonb)")).rejects.toThrow();
    await expect(db.query("insert into public.hannahbot_idempotency (route, key, plate_no, status, body) values ('release', 'k2', 'ZZTHAN1', 200, '{}'::jsonb)")).rejects.toThrow();
  });
});
