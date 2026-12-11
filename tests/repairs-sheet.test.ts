import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppsScriptSheetsClient } from "@/lib/google/apps-script";
import { SheetsFrozenError } from "@/lib/google/freeze";
import type { Repair } from "@/lib/repairs/model";
import { rowsToWrite, SHEET_HEADER, sheetRows } from "@/lib/repairs/sheet";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const job = (over: Partial<Repair>): Repair => ({
  id: "u1", key: "R1-1", unitId: null, plate: "NER9658", ym: "2019", brand: "Toyota", vehicle: "Toyota Vios", problem: "Aircon not cold", happenedOn: "2026-12-01", happenedRaw: null,
  solution: null, supplier: null, company: null, estTimeline: "2026-12-05", dueOn: "2026-12-05", status: "PENDING APPROVAL", approval: "pending", approvedBy: null, approvedAt: null,
  rejectReason: null, reportedBy: "Noel", createdAt: "2026-12-01T02:00:00Z", canDisplay: null, ...over,
});

describe("the repairs sheet", () => {
  it("has the header, then one row per job, oldest first, with plain-text dates in Manila time", () => {
    const rows = sheetRows([job({ id: "u2", key: "R2-1", createdAt: "2026-12-02T02:00:00Z", approval: "approved", status: "IN PROGRESS", approvedBy: "Ana", approvedAt: "2026-12-02T05:30:00Z", canDisplay: true }), job({})], new Map([["u2", "2026-12-03T01:00:00Z"]]));
    expect(rows[0]).toEqual([...SHEET_HEADER]);
    expect(rows.map((r) => r[0])).toEqual(["BOT ID", "R1-1", "R2-1"]);
    const second = Object.fromEntries(SHEET_HEADER.map((h, i) => [h, rows[2][i]]));
    expect(second).toMatchObject({ "REPORTED ON": "2026-12-01", PLATE: "NER9658", CAR: "Toyota Vios", STATUS: "IN PROGRESS", APPROVAL: "APPROVED", "APPROVED BY": "Ana", "DECIDED AT": "2026-12-02 13:30", DISPLAY: "Can be displayed", "LAST UPDATE": "2026-12-03 09:00" });
    expect(rows[1][SHEET_HEADER.indexOf("DISPLAY")]).toBe("Unstated");
    expect(rows[1][SHEET_HEADER.indexOf("LAST UPDATE")]).toBe("2026-12-01 10:00"); // no event: when it was made
  });

  it("writes nothing when the tab already shows the database, and ignores columns typed to the right", () => {
    const want = sheetRows([job({})], new Map());
    expect(rowsToWrite(want.map((r) => [...r, "my own note"]), want)).toBeNull();
    expect(rowsToWrite([], want)).toEqual(want);
  });

  it("rewrites a changed cell and blanks MAD's cells in rows past the jobs", () => {
    const want = sheetRows([job({})], new Map());
    const have = [want[0], want[1].map((c, i) => (i === SHEET_HEADER.indexOf("STATUS") ? "DONE" : c)), ["OLD-1", "x"]];
    const out = rowsToWrite(have, want)!;
    expect(out.slice(0, 2)).toEqual(want);
    expect(out[2]).toEqual(SHEET_HEADER.map(() => ""));
  });

  it("is written while the other sheets are frozen, and only that sheet", async () => {
    vi.stubEnv("SHEETS_WRITES", "");
    vi.stubEnv("REPAIRS_SHEET_ID", "repairs-sheet");
    vi.stubEnv("APPS_SCRIPT_URL", "https://gateway.example.test/hook");
    vi.stubEnv("APPS_SCRIPT_SECRET", "s");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: null })));
    vi.stubGlobal("fetch", fetchMock);
    const client = createAppsScriptSheetsClient();
    await expect(client.updateValues("repairs-sheet", "'REPAIRS'!A1", [["x"]])).resolves.toBeUndefined();
    await expect(client.updateValues("inventory-sheet", "'Tab'!A1", [["x"]])).rejects.toBeInstanceOf(SheetsFrozenError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
