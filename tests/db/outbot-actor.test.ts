import { beforeAll, describe, expect, it } from "vitest";
import { OUTBOT_ACTOR_ID } from "@/lib/docs/bot-out";
import { createDb, type Db } from "./harness";

// Migration 98: the OUT bot's account (switched off), its job line, where its Telegram threads are kept, and its retries.
let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

describe("the OUT bot", () => {
  it("is a switched-off Sales profile named OUT bot, and can upload, approve and be in the audit log", async () => {
    expect((await db.query("select full_name, role, disabled from public.profiles where id = $1", [OUTBOT_ACTOR_ID])).rows).toEqual([{ full_name: "OUT bot", role: "sales", disabled: true }]);
    await db.query("insert into public.unit_folders (plate_no, plate_display) values ('ZZTOUT1', 'ZZTOUT1')");
    await db.query("insert into public.folder_files (plate_no, drive_file_id, filename, source, uploaded_by, stage) values ('ZZTOUT1', 'drv-out', 'x_telegram.jpg', 'upload', $1, 'out')", [OUTBOT_ACTOR_ID]);
    await db.query("insert into public.unit_stage_approvals (plate_no, stage, approved_by, approved_by_name) values ('ZZTOUT1', 'out', $1, 'MAD (all three papers in order)')", [OUTBOT_ACTOR_ID]);
    await db.query("insert into public.audit_logs (actor_id, action, entity, after) values ($1, 'docs.out_bot_sent', 'unit_folder', '{\"plate\":\"ZZTOUT1\"}'::jsonb)", [OUTBOT_ACTOR_ID]);
  });
  it("its result jobs have their own line, and its threads and retries are kept", async () => {
    await db.query("insert into public.grokbot_jobs (id, action, bot, status, request) values ('out_result-0123456789', 'out_result', 'out_bot', 'queued', '{}'::jsonb)");
    await expect(db.query("insert into public.grokbot_jobs (id, action, bot, status, request) values ('nobody_job-0123456789', 'nobody_job', 'nobody', 'queued', '{}'::jsonb)")).rejects.toThrow();
    await db.query("insert into public.out_bot_threads (plate_no, chat_ref, sender, notes) values ('ZZTOUT1', 'chat/1', 'Ana', 'complete')");
    await db.query("insert into public.hannahbot_idempotency (route, key, plate_no, status, body) values ('out', 'k1', 'ZZTOUT1', 200, '{}'::jsonb), ('out_confirm', 'k1', 'ZZTOUT1', 200, '{}'::jsonb)");
    await expect(db.query("insert into public.hannahbot_idempotency (route, key, plate_no, status, body) values ('release', 'k1', 'ZZTOUT1', 200, '{}'::jsonb)")).rejects.toThrow();
  });
  it("re-running the migration changes nothing", async () => {
    const { readFileSync } = await import("node:fs");
    await db.exec(readFileSync("supabase/migrations/20261207000098_out_bot.sql", "utf8"));
    expect((await db.query("select count(*)::int as n from public.out_bot_threads")).rows).toEqual([{ n: 1 }]);
  });
});
