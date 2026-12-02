import { beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./harness";

let db: Db;
beforeAll(async () => { db = await createDb(); }, 60_000);

describe("the copy of the payments sheet (migration 78)", () => {
  it("keeps one row for each row of a tab, and one for each stage of a sale row", async () => {
    await db.query("insert into public.sheet_bank_lines (tab, row_no, account, line_date, credit) values ('T', 3, 'BDO 3321', '2026-11-03', 20000)");
    await expect(db.query("insert into public.sheet_bank_lines (tab, row_no, account, line_date) values ('T', 3, 'BDO 3321', '2026-11-04')")).rejects.toThrow();
    await db.query("insert into public.sheet_sale_payments (tab, row_no, stage, amount) values ('S', 3, 'reservation', 20000), ('S', 3, 'full', 70000)");
    await expect(db.query("insert into public.sheet_sale_payments (tab, row_no, stage, amount) values ('S', 3, 'reservation', 1)")).rejects.toThrow();
    await expect(db.query("insert into public.sheet_sale_payments (tab, row_no, stage, amount) values ('S', 4, 'bonus', 1)")).rejects.toThrow();
  });
  it("tracks each tab's copy", async () => {
    await db.query("insert into public.sheet_sync_tabs (tab, kind, rows_copied, synced_at) values ('T', 'bank', 5, now())");
    await expect(db.query("insert into public.sheet_sync_tabs (tab, kind) values ('U', 'other')")).rejects.toThrow();
  });
});

describe("sale payments from the sheet (migration 79)", () => {
  it("a sale record can come from the sheet, and its payments go when it goes", async () => {
    await db.query("insert into public.car_sales (plate_no, buyer, source, source_key) values ('NKH7462', 'JUAN', 'sheet', 'sheet|T|NKH7462')");
    const { rows } = await db.query<{ id: string }>("select id from public.car_sales where plate_no = 'NKH7462'");
    await db.query("insert into public.car_sale_payments (sale_id, plate_no, stage, amount, source_tab, source_row) values ($1, 'NKH7462', 'reservation', 20000, 'T', 3)", [rows[0].id]);
    await expect(db.query("insert into public.car_sale_payments (sale_id, plate_no, stage, amount, source_tab, source_row) values ($1, 'NKH7462', 'reservation', 1, 'T', 3)", [rows[0].id])).rejects.toThrow();
    await expect(db.query("insert into public.car_sale_payments (sale_id, plate_no, stage, amount, source_tab, source_row) values ($1, 'NKH7462', 'bonus', 1, 'T', 4)", [rows[0].id])).rejects.toThrow();
    await db.query("delete from public.car_sales where id = $1", [rows[0].id]);
    expect((await db.query("select 1 from public.car_sale_payments")).rows.length).toBe(0);
  });
});

describe("the copy of the Buy and Sell sheets (migration 80)", () => {
  it("keeps one row for each row of a tab, with names as lists", async () => {
    await db.query("insert into public.sheet_purchases (tab, row_no, plate_no, price, team) values ('NOVEMBER 2026', 2, 'AAA1111', 400000, '{KAREN,JUSTINE}')");
    await expect(db.query("insert into public.sheet_purchases (tab, row_no, plate_no) values ('NOVEMBER 2026', 2, 'BBB2222')")).rejects.toThrow();
    await db.query("insert into public.sheet_holds (row_no, plate_no, hold_amount, settled) values (3, 'DAR4015', 100000, false)");
    await db.query("insert into public.sheet_sold_rows (tab, row_no, plate_no, status, release_date) values ('Nov2026_Sold', 3, 'BBB2222', 'FULLY PAID', '2026-11-05'), ('Jan-Sept2026_Sold', 3, 'BBB2222', 'RESERVATION', null)");
    // a row that could not be read for sure is kept, with its cells as typed and what to check
    await db.query(`insert into public.sheet_sale_entries (tab, row_no, client, raw, problems) values ('Nov2026_Entries', 2, 'JONG', '{"DATE ENTERED": "Nov 31st"}', '{"date entered not understood: \\"Nov 31st\\""}')`);
    await db.query("insert into public.sheet_purchases (tab, row_no, unit, problems) values ('DEC 2025', 17, '2025/2026 Honda Civic', '{no plate}')");
    const { rows: look } = await db.query<{ n: number }>("select (select count(*) from public.sheet_purchases where cardinality(problems) > 0) + (select count(*) from public.sheet_sale_entries where cardinality(problems) > 0) as n");
    expect(Number(look[0].n)).toBe(2);
    const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.sheet_sold_rows where plate_no = 'BBB2222'");
    expect(rows[0].n).toBe(2);
  });
  it("tracks each tab's copy, per sheet", async () => {
    await db.query("insert into public.sheet_copy_tabs (sheet, tab, kind, rows_copied, synced_at) values ('buy', 'HOLD', 'hold', 5, now()), ('sell', 'HOLD', 'sold', 0, null)");
    await expect(db.query("insert into public.sheet_copy_tabs (sheet, tab, kind) values ('inventory', 'X', 'hold')")).rejects.toThrow();
    await expect(db.query("insert into public.sheet_copy_tabs (sheet, tab, kind) values ('buy', 'Y', 'bank')")).rejects.toThrow();
  });
});

describe("replacing a tab's rows in one step (migration 80)", () => {
  const replace = (table: string, tab: string, rows: unknown[]) => db.query<{ n: number }>("select public.replace_sheet_rows($1, $2, $3::jsonb) as n", [table, tab, JSON.stringify(rows)]);
  it("swaps the rows of that tab only, with lists, raw cells and defaults", async () => {
    await replace("sheet_sold_rows", "Oct2026_Sold", [{ tab: "Oct2026_Sold", row_no: 2, plate_no: "NIP8302" }]);
    const { rows } = await replace("sheet_sold_rows", "Nov2026_Sold", [
      { tab: "Nov2026_Sold", row_no: 2, plate_no: "NIJ6385", salesman: ["SWEET"], agreed_price: 460000, raw: { "PLATE #": "NIJ6385" }, problems: [] },
      { tab: "Nov2026_Sold", row_no: 3, plate_no: "NGR7230", salesman: [], agreed_price: null, raw: {}, problems: ['release date not understood: "soon"'] },
    ]);
    expect(Number(rows[0].n)).toBe(2);
    await replace("sheet_sold_rows", "Nov2026_Sold", [{ tab: "Nov2026_Sold", row_no: 4, plate_no: "AAA1111" }]);
    const { rows: left } = await db.query<{ tab: string; plate_no: string; salesman: string[]; status: string }>("select tab, plate_no, salesman, status from public.sheet_sold_rows where tab in ('Oct2026_Sold', 'Nov2026_Sold') order by tab, row_no");
    expect(left).toEqual([{ tab: "Nov2026_Sold", plate_no: "AAA1111", salesman: [], status: "" }, { tab: "Oct2026_Sold", plate_no: "NIP8302", salesman: [], status: "" }]);
  });
  it("changes nothing when a row is wrong, and refuses any other table", async () => {
    await expect(replace("sheet_sold_rows", "Nov2026_Sold", [{ tab: "Nov2026_Sold", row_no: 5, plate_no: "X" }, { tab: "Nov2026_Sold", row_no: 5, plate_no: "Y" }])).rejects.toThrow();
    const { rows } = await db.query<{ plate_no: string }>("select plate_no from public.sheet_sold_rows where tab = 'Nov2026_Sold'");
    expect(rows.map((r) => r.plate_no)).toEqual(["AAA1111"]);
    await expect(replace("profiles", "x", [])).rejects.toThrow(/not a sheet copy table/);
  });
  it("a bank line may have no date, and an empty list empties the tab", async () => {
    await replace("sheet_bank_lines", "BDO (JULY2026)", [{ tab: "BDO (JULY2026)", row_no: 3, account: "BDO 3321", line_date: null, credit: 20000, problems: ["no date"] }]);
    expect((await db.query("select 1 from public.sheet_bank_lines where tab = 'BDO (JULY2026)'")).rows.length).toBe(1);
    await replace("sheet_bank_lines", "BDO (JULY2026)", []);
    expect((await db.query("select 1 from public.sheet_bank_lines where tab = 'BDO (JULY2026)'")).rows.length).toBe(0);
    await replace("sheet_holds", "HOLD", [{ row_no: 3, plate_no: "DAR4015" }]);
    await replace("sheet_holds", "HOLD", [{ row_no: 4, plate_no: "NES5587" }]);
    expect((await db.query<{ row_no: number }>("select row_no from public.sheet_holds")).rows).toEqual([{ row_no: 4 }]);
  });
});

describe("the copy of the price list (migration 81)", () => {
  it("replaces the INVENTORY 2026 rows in one step, and the Data check takes the new fields and says which run made an item", async () => {
    const replace = (rows: unknown[]) => db.query("select public.replace_sheet_rows('sheet_inventory_rows', 'INVENTORY 2026', $1::jsonb)", [JSON.stringify(rows)]);
    await replace([{ row_no: 4, plate_no: "NBU4875", list_price: 228000, raw: { "PLATE NUMBER": "NBU4875" }, problems: [] }, { row_no: 9, plate_no: "", list_price: null, raw: {}, problems: ["no plate"] }]);
    await replace([{ row_no: 5, plate_no: "NCQ9913", list_price: 999000, raw: {}, problems: [] }]);
    expect((await db.query<{ row_no: number }>("select row_no from public.sheet_inventory_rows")).rows).toEqual([{ row_no: 5 }]);
    await db.query("insert into public.sheet_copy_tabs (sheet, tab, kind) values ('pricelist', 'INVENTORY 2026', 'inventory')");
    await db.query("insert into public.car_sync_items (plate_no, field, list_value, docs_value, message, source) values ('NBU4875', 'list_price', '228000', '230000', 'Price differs', 'pricelist_copy'), ('NAA1111', 'not_on_list', null, 'Onhand', 'Not on the list', 'pricelist_copy')");
    await expect(db.query("insert into public.car_sync_items (plate_no, field, message, source) values ('X', 'list_price', 'x', 'robot')")).rejects.toThrow();
    const { rows } = await db.query<{ source: string }>("select source from public.car_sync_items where plate_no = 'NBU4875'");
    expect(rows[0].source).toBe("pricelist_copy");
  });
});

describe("the copy of SOLD INFORMATION (migration 83)", () => {
  it("replaces the tab's rows in one step, with the state from the colour", async () => {
    const replace = (rows: unknown[]) => db.query("select public.replace_sheet_rows('sheet_sold_info_rows', 'SOLD - FOR TRANSFER', $1::jsonb)", [JSON.stringify(rows)]);
    await replace([{ row_no: 3, plate_no: "NKF4771", state: "released", agreed_price: 460000, raw: {}, problems: [] }, { row_no: 5, plate_no: "NGA8085", state: "transferred", agreed_price: null, raw: {}, problems: ["agreed price not understood"] }]);
    await replace([{ row_no: 7, plate_no: "NDZ7659", state: "open", agreed_price: null, raw: {}, problems: [] }]);
    expect((await db.query<{ row_no: number }>("select row_no from public.sheet_sold_info_rows")).rows).toEqual([{ row_no: 7 }]);
    await expect(replace([{ row_no: 8, plate_no: "X", state: "sold", agreed_price: null, raw: {}, problems: [] }])).rejects.toThrow();
    await replace([{ row_no: 9, plate_no: "NEV4082", state: "attention", agreed_price: null, raw: {}, problems: [] }]); // migration 84: red rows
    await db.query("insert into public.sheet_copy_tabs (sheet, tab, kind) values ('soldinfo', 'SOLD - FOR TRANSFER', 'for_transfer')");
  });
});

describe("requests to the sheet grokbot (migration 85)", () => {
  it("keeps a request and the grokbot's answer; the queue takes the sheet bot", async () => {
    const { rows } = await db.query<{ id: string }>("insert into public.sold_sheet_requests (plate_no, kind, details) values ('NKF4771', 'new_sale', '{\"sales_agent\":\"DAVID\"}') returning id");
    await expect(db.query("insert into public.sold_sheet_requests (plate_no, kind) values ('nkf 4771', 'new_sale')")).rejects.toThrow();
    await db.query("insert into public.grokbot_jobs (id, action, bot, status, request) values ('sold_sheet_update-0123456789', 'sold_sheet_update', 'sold_sheet', 'queued', '{}')");
    await db.query("update public.sold_sheet_requests set status = 'sent', job_id = 'sold_sheet_update-0123456789' where id = $1", [rows[0].id]);
    await db.query("delete from public.sold_sheet_requests where id = $1", [rows[0].id]);
    // migration 88: the table of uploaded photos is gone (MAD sends the car's own photos)
    expect((await db.query("select to_regclass('public.sold_sheet_files') as t")).rows[0]).toEqual({ t: null });
  });
});

describe("the copy of the IN LIEU OF DOCS tab (migration 93)", () => {
  it("is replaced in one step like the other tabs, and its copy is tracked", async () => {
    const n = await db.query<{ n: number }>(`select public.replace_sheet_rows('sheet_in_lieu', 'IN LIEU OF DOCS', '[{"tab":"IN LIEU OF DOCS","row_no":2,"plate_no":"WOB609","buyer":"KEVIN","amount":10000,"status":"Not Yet Paid"}]'::jsonb) as n`);
    expect(n.rows[0].n).toBe(1);
    await db.query("insert into public.sheet_sync_tabs (tab, kind) values ('IN LIEU OF DOCS', 'inlieu')");
  });
});

describe("the passbook's sale rows as a whole (migration 94)", () => {
  it("keeps each row with its fill's meaning, takes trade-ins as payments, and keeps what the latest row says on the sale", async () => {
    const n = await db.query<{ n: number }>(`select public.replace_sheet_rows('sheet_sale_rows', 'SALES MONITORING OCTOBER 2026', '[{"tab":"SALES MONITORING OCTOBER 2026","row_no":17,"plate_no":"NBS7981","buyer":"DANIEL ANGELO PUMARA","trade_in_value":580000,"sheet_balance":0,"state":"done"}]'::jsonb) as n`);
    expect(n.rows[0].n).toBe(1);
    await expect(db.query("insert into public.sheet_sale_rows (tab, row_no, state) values ('T', 1, 'purple')")).rejects.toThrow();
    await db.query("insert into public.car_sales (plate_no, buyer, source, source_key, passbook_balance, passbook_row, passbook_state) values ('NBS7981', 'DANIEL', 'sheet', 'sheet|O|NBS7981', 0, 'SALES MONITORING OCTOBER 2026 row 17', 'done')");
    const { rows } = await db.query<{ id: string }>("select id from public.car_sales where plate_no = 'NBS7981'");
    await db.query("insert into public.car_sale_payments (sale_id, plate_no, stage, amount, source_tab, source_row) values ($1, 'NBS7981', 'trade_in', 580000, 'O', 17)", [rows[0].id]);
  });
});
