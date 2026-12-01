import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./harness";

// One number per car (migration 90): it goes up with every change the car's page shows, so the page asks for it instead of reading every table.
let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

const version = async (plate: string) => Number((await db.query<{ version: string }>("select version from public.car_versions where plate_no = $1", [plate])).rows[0]?.version ?? 0);

describe("the car's version number", () => {
  it("goes up when the car's record, its folder or its approvals change", async () => {
    await db.query("insert into public.docs_units (plate_no, plate_display) values ('VER0001', 'VER 0001')");
    const first = await version("VER0001");
    expect(first).toBeGreaterThan(0);
    await db.query("update public.docs_units set color = 'RED' where plate_no = 'VER0001'");
    expect(await version("VER0001")).toBe(first + 1);
    await db.query("insert into public.unit_stage_approvals (plate_no, stage, approved_at) values ('VER0001', 'out', now())");
    expect(await version("VER0001")).toBe(first + 2);
    await db.query("delete from public.unit_stage_approvals where plate_no = 'VER0001'");
    expect(await version("VER0001")).toBe(first + 3);
  });
  it("leaves the other cars alone", async () => {
    await db.query("insert into public.docs_units (plate_no, plate_display) values ('VER0002', 'VER 0002')");
    const other = await version("VER0001");
    await db.query("update public.docs_units set color = 'BLUE' where plate_no = 'VER0002'");
    expect(await version("VER0001")).toBe(other);
  });
});
