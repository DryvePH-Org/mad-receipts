import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./harness";

let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

describe("DocsBot's scan finished notice (migration 86)", () => {
  it("the workflow row carries the notice: due, sent, attempts (0 to 20) and a short error", async () => {
    await db.query("insert into public.unit_workflow (plate_no, docsbot_notice_due_at) values ('ZZT0002', now())");
    const { rows } = await db.query<{ docsbot_notice_attempts: number; docsbot_notice_sent_at: string | null }>("select docsbot_notice_attempts, docsbot_notice_sent_at from public.unit_workflow where plate_no = 'ZZT0002'");
    expect(rows[0]).toEqual({ docsbot_notice_attempts: 0, docsbot_notice_sent_at: null });
    await expect(db.query("update public.unit_workflow set docsbot_notice_attempts = 21 where plate_no = 'ZZT0002'")).rejects.toThrow();
    await expect(db.query("update public.unit_workflow set docsbot_notice_attempts = -1 where plate_no = 'ZZT0002'")).rejects.toThrow();
    await expect(db.query("update public.unit_workflow set docsbot_notice_error = repeat('x', 301) where plate_no = 'ZZT0002'")).rejects.toThrow();
    await db.query("update public.unit_workflow set docsbot_notice_attempts = 6, docsbot_notice_error = 'DocsBot answered HTTP 500.', docsbot_notice_due_at = null, docsbot_notice_sent_at = now() where plate_no = 'ZZT0002'");
  });
});
