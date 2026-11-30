import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./fake-table-db";

// DocsBot's upload marks the car's "scan finished" notice due: with an upsert, because a car DocsBot has just added has no workflow row yet.
const db = fakeDb();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db.client }));

beforeEach(() => { process.env.DOCS_READER = "grokbot"; db.tables.unit_workflow = []; });
afterEach(() => { delete process.env.DOCS_READER; });

describe("finishing a DocsBot upload", () => {
  it("makes the notice due for a new car (no workflow row yet) and for a car that has one", async () => {
    const { defaultBotAddDeps } = await import("@/lib/docs/bot-add");
    const deps = defaultBotAddDeps();
    await deps.finishBatch("ZZT 0002"); // the scanner is not set up here: no job starts, the notice is still due
    expect(db.tables.unit_workflow).toEqual([expect.objectContaining({ plate_no: "ZZT0002", scan_notified_at: null, docsbot_notice_attempts: 0, docsbot_notice_error: null })]);
    expect(db.tables.unit_workflow[0].docsbot_notice_due_at).toEqual(expect.any(String));
    db.tables.unit_workflow.push({ plate_no: "ZZT0001", scan_notified_at: "2026-11-29T00:00:00.000Z", docsbot_notice_attempts: 4, docsbot_notice_error: "DocsBot answered HTTP 500.", docs_approved_at: null });
    await deps.finishBatch("ZZT0001");
    expect(db.tables.unit_workflow.find((r) => r.plate_no === "ZZT0001")).toMatchObject({ scan_notified_at: null, docsbot_notice_attempts: 0, docsbot_notice_error: null, docs_approved_at: null });
  });
});
