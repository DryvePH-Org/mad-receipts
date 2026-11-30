import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./harness";

// Per-person module access columns, on the project's real migrations.
let db: Db;
let id: string;
beforeAll(async () => {
  db = await createDb();
  id = (await db.query<{ id: string }>("insert into auth.users (email) values ('m@example.test') returning id")).rows[0].id;
}, 60_000);

describe("module access columns", () => {
  it("start empty for every account", async () => {
    expect((await db.query("select module_grants, module_denies from public.profiles where id = $1", [id])).rows[0]).toEqual({ module_grants: [], module_denies: [] });
  });
  it("accept real modules and refuse made-up ones", async () => {
    await db.query("update public.profiles set module_grants = array['dashboard'], module_denies = array['reminders'] where id = $1", [id]);
    await expect(db.query("update public.profiles set module_grants = array['nothing'] where id = $1", [id])).rejects.toThrow();
    await expect(db.query("update public.profiles set module_denies = array['dashboard','x'] where id = $1", [id])).rejects.toThrow();
  });
});

describe("the Dashboard's tabs, given one by one (migration 87)", () => {
  it("an old grant or hide of the whole Dashboard becomes the three tabs; the modules added since can be given; junk is still refused", async () => {
    // the live database as it was: migration 31's list of names, which does not know the three tabs (the first run of 87 failed on it)
    await db.exec(`alter table public.profiles drop constraint if exists profiles_module_values_check;
      alter table public.profiles add constraint profiles_module_values_check check (
        module_grants <@ array['dashboard','cars','register','new','deals','approvals','reminders','documents','upload','cash','activity','settings','users','sync']
        and module_denies <@ array['dashboard','cars','register','new','deals','approvals','reminders','documents','upload','cash','activity','settings','users','sync']);`);
    await db.query("update public.profiles set module_grants = array['dashboard','deals'], module_denies = array['dashboard'] where id = $1", [id]);
    // run migration 87 on it (and it is safe to run twice)
    const sql = (await import("node:fs")).readFileSync("supabase/migrations/20261130000087_dashboard_tabs_access.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const { rows } = await db.query<{ module_grants: string[]; module_denies: string[] }>("select module_grants, module_denies from public.profiles where id = $1", [id]);
    expect([...rows[0].module_grants].sort()).toEqual(["dash_buy", "dash_payments", "dash_sell", "deals"]);
    expect([...rows[0].module_denies].sort()).toEqual(["dash_buy", "dash_payments", "dash_sell"]);
    await db.query("update public.profiles set module_grants = array['dash_payments','soldinfo','pricing','repairs','transfer','home','add'], module_denies = '{}' where id = $1", [id]);
    await expect(db.query("update public.profiles set module_grants = array['dash_everything'] where id = $1", [id])).rejects.toThrow();
  });
});

describe("reset_deal_numbers (Settings → Delete all transactions)", () => {
  it("refuses while any deal exists, and restarts the numbers at D1001 once there are none", async () => {
    const payload = {
      receipt_no: "D-RESET-1", receipt_date: "2026-11-07", kind: "partial", buyer: { name: "Test Buyer" },
      units: [{ make_type: "2023 Toyota Vios", plate: "ZZT 9001" }], price: "500000", sale_type: "cash", due: { mode: "text", text: "soon" },
      payments: [{ method: "cash", amount: "100000" }],
    };
    await db.query("select public.submit_receipt($1, $2::jsonb, false)", [id, JSON.stringify(payload)]);
    expect(Number((await db.query<{ n: string }>("select count(*)::text as n from public.deals")).rows[0].n)).toBe(1);
    await expect(db.query("select public.reset_deal_numbers()")).rejects.toThrow(/deals_exist/);
    // what the app does: receipts and jobs first, then the deals
    await db.query("delete from public.sync_jobs");
    await db.query("delete from public.receipts");
    await db.query("delete from public.deals");
    await db.query("select public.reset_deal_numbers()");
    const next = await db.query<{ deal_no: string }>("select (select 'D' || nextval('public.deal_no_seq')) as deal_no");
    expect(next.rows[0].deal_no).toBe("D1001");
  });
});

describe("approving and settings follow a person's modules (migration 21)", () => {
  const person = async (email: string, role: string, grants: string[] = [], denies: string[] = []) => {
    const pid = (await db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
    await db.query("update public.profiles set role = $2, module_grants = $3, module_denies = $4 where id = $1", [pid, role, grants, denies]);
    return pid;
  };
  const can = async (pid: string, mod: string) => (await db.query<{ ok: boolean }>("select public.can_use_module($1, $2) as ok", [pid, mod])).rows[0].ok;

  it("a granted person has the module, an ordinary one or one who hid it does not (hiding wins)", async () => {
    expect(await can(await person("gr@x.test", "sales", ["approvals"]), "approvals")).toBe(true);
    expect(await can(await person("sa@x.test", "sales"), "approvals")).toBe(false);
    expect(await can(await person("hg@x.test", "sales", ["approvals"], ["approvals"]), "approvals")).toBe(false);
  });
  it("a Super Admin always has settings; an Admin and others only when granted", async () => {
    expect(await can(await person("ad@x.test", "super_admin", [], ["settings"]), "settings")).toBe(true);
    expect(await can(await person("st@x.test", "sales", ["settings"]), "settings")).toBe(true);
    expect(await can(await person("no@x.test", "admin"), "settings")).toBe(false);
  });
  it("a saved receipt is final: there is nothing left to review, whoever tries", async () => {
    const sales = await person("s2@x.test", "sales");
    const approver = await person("a2@x.test", "super_admin");
    const payload = { receipt_no: "D-MOD-1", receipt_date: "2026-11-07", kind: "partial", buyer: { name: "Test Buyer" }, units: [{ make_type: "2023 Toyota Vios", plate: "ZZT 9101" }], price: "500000", sale_type: "cash", due: { mode: "text", text: "soon" }, payments: [{ method: "cash", amount: "100000" }] };
    const r = (await db.query<{ r: { receipt_id: string } }>("select public.submit_receipt($1, $2::jsonb, false) as r", [sales, JSON.stringify(payload)])).rows[0].r;
    const rec = (await db.query<{ status: string; reviewed_by: string }>("select status, reviewed_by from public.receipts where id = $1", [r.receipt_id])).rows[0];
    expect(rec).toEqual({ status: "approved", reviewed_by: sales });
    await expect(db.query("select public.review_receipt($1, $2, true)", [approver, r.receipt_id])).rejects.toThrow(/not_pending|not_approver/);
  });
});

describe("the number of a transaction is its first receipt's number (migration 70)", () => {
  it("names the deal after the first receipt, leaves it alone for the later receipts, and keeps the old number in the history", async () => {
    const payload = (no: string, deal_id: string | null = null) => ({
      deal_id, receipt_no: no, receipt_date: "2026-11-07", kind: "partial", buyer: { name: "Number Buyer" }, units: [{ make_type: "2023 Toyota Vios", plate: "ZZT 9188" }], price: "500000", sale_type: "cash",
      due: { mode: "text", text: "soon" }, payments: [{ method: "cash", amount: "100000" }],
    });
    const first = (await db.query<{ r: { deal_id: string; deal_no: string } }>("select public.submit_receipt($1, $2::jsonb, false) as r", [id, JSON.stringify(payload("2652"))])).rows[0].r;
    expect((await db.query<{ deal_no: string }>("select deal_no from public.deals where id = $1", [first.deal_id])).rows[0].deal_no).toBe("2652");
    await db.query("select public.submit_receipt($1, $2::jsonb, false)", [id, JSON.stringify({ ...payload("2700", first.deal_id), buyer: undefined, units: undefined, price: undefined, sale_type: undefined, due: undefined })]);
    expect((await db.query<{ deal_no: string }>("select deal_no from public.deals where id = $1", [first.deal_id])).rows[0].deal_no).toBe("2652"); // the second receipt does not rename it
    const log = (await db.query<{ after: { was: string; now: string } }>("select after from public.audit_logs where action = 'deal.renumbered' order by created_at desc limit 1")).rows[0].after;
    expect(log.now).toBe("2652");
    expect(log.was).toMatch(/^D\d+$/);
  }, 60_000);
});
