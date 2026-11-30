import { describe, expect, it } from "vitest";
import { parseHolds, parsePurchases } from "@/lib/dashboard/buy";
import { copyTabs } from "@/lib/dashboard/copy-plan";
import { readTabsAtOnce } from "@/lib/dashboard/fast-copy";
import { parseEntries, parseSold } from "@/lib/dashboard/sell";
import { BUYING_SHEET_ID, CONSOLIDATED_SHEET_ID, loadTabInfo, PASSBOOK_SHEET_ID } from "@/lib/dashboard/sheets";
import { parseBankTab, parseSalesTab } from "@/lib/payments/parse";
import { wantedTabs } from "@/lib/payments/plan";

// A read-only look at what the copy buttons would put in MAD from the three real sheets: rows per tab, and the rows kept with something to check.
// Nothing is written anywhere. Run: npm run test:live -- sheet-copy

type Parsed = { problems: string[] };
const report = (tab: string, cells: string[][], rows: Parsed[]) => {
  const flagged = rows.filter((r) => r.problems.length);
  console.log(`${tab.padEnd(52)} ${String(cells.length).padStart(4)} sheet rows → ${String(rows.length).padStart(4)} copied, ${flagged.length} to check${flagged.length ? `: ${flagged.slice(0, 3).map((r) => r.problems.join("; ")).join(" | ")}` : ""}`);
  return { rows: rows.length, flagged: flagged.length };
};

async function each(sheetId: string, tabs: string[], parse: (tab: string, cells: string[][]) => Parsed[]) {
  let rows = 0, flagged = 0;
  for (let i = 0; i < tabs.length; i += 6) {
    const read = await readTabsAtOnce(sheetId, tabs.slice(i, i + 6));
    for (const tab of tabs.slice(i, i + 6)) {
      const got = read.get(tab);
      if (!got?.rows) { console.log(`${tab}: could not be read (${got?.error})`); continue; }
      const r = report(tab, got.rows, parse(tab, got.rows));
      rows += r.rows; flagged += r.flagged;
    }
  }
  return { rows, flagged };
}

describe("the copy of the real sheets (read only)", () => {
  it("buying", async () => {
    const tabs = copyTabs("buy", (await loadTabInfo(BUYING_SHEET_ID)).map((t) => t.name));
    const r = await each(BUYING_SHEET_ID, tabs.map((t) => t.tab), (tab, cells) => (tab === "HOLD" ? parseHolds(cells) : parsePurchases(cells, tab)));
    console.log(`BUYING: ${r.rows} rows, ${r.flagged} to check\n`);
    expect(r.rows).toBeGreaterThan(0);
  }, 300_000);

  it("selling", async () => {
    const tabs = copyTabs("sell", (await loadTabInfo(CONSOLIDATED_SHEET_ID)).map((t) => t.name));
    const r = await each(CONSOLIDATED_SHEET_ID, tabs.map((t) => t.tab), (tab, cells) => (/_Entries$/i.test(tab) ? parseEntries(cells, tab) : parseSold(cells, tab)));
    console.log(`SELLING: ${r.rows} rows, ${r.flagged} to check\n`);
    expect(r.rows).toBeGreaterThan(0);
  }, 300_000);

  it("payments", async () => {
    const tabs = wantedTabs((await loadTabInfo(PASSBOOK_SHEET_ID)).map((t) => t.name));
    const r = await each(PASSBOOK_SHEET_ID, tabs.map((t) => t.tab), (tab, cells) => (tabs.find((t) => t.tab === tab)?.kind === "bank" ? parseBankTab(cells, tab) : parseSalesTab(cells, tab)));
    console.log(`PAYMENTS: ${r.rows} rows, ${r.flagged} to check\n`);
    expect(r.rows).toBeGreaterThan(0);
  }, 300_000);
});
