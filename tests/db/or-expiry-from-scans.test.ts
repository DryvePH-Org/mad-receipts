import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./harness";

// Migration 99: the cars already scanned get their OR expiry from the "valid until" read on their official receipts.
let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

const MIGRATION = readFileSync("supabase/migrations/20261214000099_or_expiry_from_scans.sql", "utf8");
const car = async (plate: string, or: string | null) => {
  await db.query("insert into public.docs_units (plate_no, plate_display, or_expiry) values ($1, $1, $2)", [plate, or]);
  await db.query("insert into public.unit_folders (plate_no, plate_display) values ($1, $1)", [plate]);
};
let n = 0;
const photo = (plate: string, detections: unknown[], archive: string | null = null, status = "done") =>
  db.query("insert into public.folder_files (plate_no, drive_file_id, filename, read_status, archive, details) values ($1, $2, $2, $3, $4, $5)", [plate, `f${++n}`, status, archive, JSON.stringify({ detections })]);
const or = (validUntil: string, plate: string | null = null) => ({ type: "official_receipt", confidence: 0.95, plate, validUntil });
const orOf = async (plate: string) => (await db.query<{ or_expiry: string | null }>("select to_char(or_expiry, 'YYYY-MM-DD') as or_expiry from public.docs_units_current where plate_no = $1", [plate])).rows[0].or_expiry;

describe("the OR expiry from the scanned papers", () => {
  it("fills an empty date and moves an older one forward, with the latest receipt; never back", async () => {
    await car("ORS0001", null); await photo("ORS0001", [or("2026-03-31"), or("2027-03-31", "ORS 0001")]);
    await car("ORS0002", "2026-01-31"); await photo("ORS0002", [or("2026-06-30")]);
    await car("ORS0003", "2028-01-31"); await photo("ORS0003", [or("2026-06-30")]);
    await car("ORS0004", null); await photo("ORS0004", [or("2027-05-31")], "transfer");
    await db.exec(MIGRATION);
    expect(await Promise.all(["ORS0001", "ORS0002", "ORS0003", "ORS0004"].map(orOf))).toEqual(["2027-03-31", "2026-06-30", "2028-01-31", "2027-05-31"]);
    const hist = await db.query<{ source: string }>("select source from public.docs_unit_history where plate_no = 'ORS0002' and field = 'or_expiry'");
    expect(hist.rows.map((r) => r.source)).toEqual(["scanner"]);
  });
  it("leaves out another plate's receipt, a payment paper, an unread photo, a bad date and other papers", async () => {
    await car("ORS0010", null);
    await photo("ORS0010", [or("2027-01-31", "ABC1234"), or("2026-02-30"), or("2040-01-01"), { type: "certificate_of_registration", confidence: 0.9, validUntil: "2027-01-31" }]);
    await photo("ORS0010", [or("2027-02-28")], "payment");
    await photo("ORS0010", [or("2027-03-31")], null, "pending");
    await db.exec(MIGRATION);
    expect(await orOf("ORS0010")).toBeNull();
  });
});
