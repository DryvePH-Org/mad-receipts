"use client";

import Link from "next/link";
import { Pill, type Tone } from "@/components/shared/status-badge";
import type { SoldInfoView } from "@/lib/soldinfo/copy-server";
import { formatDate, manilaToday } from "@/lib/dates";
import { orLabel, orStatus } from "@/lib/docsbible/or-expiry";
import { Board, type Column, type Detail, type Filter, type Sort } from "../dashboard/boards";
import { peso } from "../dashboard/parts";

// The SOLD - FOR TRANSFER tab as MAD copied it: newest first, a search box, filters, and each row opening its details and the car's Sale and transfer tab.

const STATE: Record<SoldInfoView["state"], { label: string; tone: Tone }> = {
  open: { label: "In process", tone: "zinc" },
  transferred: { label: "Transferred CR back", tone: "amber" },
  released: { label: "Released to client", tone: "emerald" },
  attention: { label: "Needs attention", tone: "red" },
};
/** What to read first about a row: a row that needs attention leads with its latest remarks (AF), the others with the newest step. */
const latest = (r: SoldInfoView) => (r.state === "attention" ? [r.remarks, r.needToDo, r.daily, r.next] : [r.next, r.daily, r.remarks]).find(Boolean) || "";
const sub = "text-xs font-normal text-muted-foreground";

const filters: Filter<SoldInfoView>[] = [
  { id: "month", label: "Month", all: "Every month", options: [], pick: (r) => [r.month ?? "No month"] },
  { id: "state", label: "Status", all: "Every status", options: Object.values(STATE).map((s) => s.label), pick: (r) => [STATE[r.state].label] },
  { id: "agent", label: "Sales agent", all: "Every agent", options: [], pick: (r) => [r.agent || "No agent"] },
  { id: "or", label: "OR", all: "Any OR", options: ["OR expired", "OR expires within 30 days", "OR expired or expires within 30 days"], pick: (r) => { const s = orStatus(r.orExpiry, manilaToday()).state; return s === "overdue" ? ["OR expired", "OR expired or expires within 30 days"] : s === "soon" ? ["OR expires within 30 days", "OR expired or expires within 30 days"] : []; } },
  { id: "check", label: "To check", all: "Every row", options: ["Something to check"], pick: (r) => (r.problems.length ? ["Something to check"] : []) },
];

/** "OR expired 5 days ago" (red) or "OR expires in 12 days" (amber); nothing when the OR is fine or has no date */
const orNote = (r: SoldInfoView) => { const o = orStatus(r.orExpiry, manilaToday()); return o.state === "overdue" || o.state === "soon" ? <p className={`text-xs font-medium ${o.state === "overdue" ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400"}`}>{orLabel(o)}</p> : null; };
/** By the OR date: the most days expired first, or the latest expiry first; rows with no OR date always last. */
const byOr = (dir: 1 | -1) => (a: SoldInfoView, b: SoldInfoView) => (!a.orExpiry ? (b.orExpiry ? 1 : 0) : !b.orExpiry ? -1 : dir * a.orExpiry.localeCompare(b.orExpiry));
const sorts: Sort<SoldInfoView>[] = [{ label: "OR: most days expired first", compare: byOr(1) }, { label: "OR: latest expiry first", compare: byOr(-1) }];
const unit = (r: SoldInfoView) => <div>{r.car || "Unit not written"}<p className={sub}><span className="font-mono">{r.plate || "no plate"}</span>{r.agent ? ` · ${r.agent}` : ""} · row {r.rowNo}</p></div>;
const columns: Column<SoldInfoView>[] = [
  { head: "Unit", cell: unit },
  { head: "Buyer", cell: (r) => <div>{r.buyer || "—"}<p className={sub}>{r.contact || r.buyerAddress || ""}</p></div> },
  { head: "Sold", cell: (r) => <div>{r.dateSold ? formatDate(r.dateSold) : "—"}<p className={sub}>{r.agreedPrice !== null ? peso(r.agreedPrice) : ""}</p></div> },
  { head: "Status", cell: (r) => <div className="space-y-1"><Pill tone={STATE[r.state].tone}>{STATE[r.state].label}</Pill>{orNote(r)}{r.problems.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{r.problems.length} to check</p>}</div> },
  { head: "Latest", cell: (r) => <p className={r.state === "attention" ? "max-w-64 text-xs font-medium text-red-700 dark:text-red-300" : "max-w-64 text-xs text-muted-foreground"}>{latest(r) || "—"}</p> },
];

const line = (label: string, value: string | null | undefined) => (value ? <div className="grid grid-cols-[9rem_1fr] gap-2"><span className="text-muted-foreground">{label}</span><span className="break-words">{value}</span></div> : null);
const detail: Detail<SoldInfoView> = {
  title: (r) => `${r.car || "Unit"} · ${r.plate || `row ${r.rowNo}`}`,
  body: (r) => (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2"><Pill tone={STATE[r.state].tone}>{STATE[r.state].label}</Pill>{r.month && <span className="text-muted-foreground">{r.month} · row {r.rowNo}</span>}</div>
      {r.state === "attention" && <div className="rounded-lg bg-red-50 p-3 text-red-950 dark:bg-red-500/10 dark:text-red-100"><p className="text-xs font-medium uppercase">Needs attention: latest remarks</p><p>{r.remarks || r.needToDo || r.daily || "No remarks written in the sheet."}</p></div>}
      {r.problems.length > 0 && <ul className="list-disc space-y-1 rounded-lg bg-amber-50 p-3 pl-6 text-amber-950 dark:bg-amber-500/10 dark:text-amber-100">{r.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="space-y-1.5">
        {line("Sales agent", r.agent)}{line("Date sold", r.dateSold ? formatDate(r.dateSold) : null)}{line("Agreed price", r.agreedPrice !== null ? peso(r.agreedPrice) : null)}
        {line("Buyer", r.buyer)}{line("Contact", r.contact)}{line("Buyer address", r.buyerAddress)}
        {line("CR owner", r.owner)}{line("CR field office", r.crOffice)}{line("OR valid until", r.orExpiry ? `${formatDate(r.orExpiry)} (${orLabel(orStatus(r.orExpiry, manilaToday()))})` : r.latestOr)}{line("Chassis", r.chassis)}{line("Engine", r.engine)}
        {line("Liaison", r.liaison)}{line("Liaison status", r.liaisonStatus)}{line("Need to do", r.needToDo)}{line("Remarks", r.remarks)}{line("Daily remarks", r.daily)}{line("Next procedure", r.next)}
      </div>
      {r.plate && <Link href={`/documents/${r.plate}?tab=sale`} className="inline-block font-medium text-primary underline underline-offset-2">Open the car&apos;s Sale and transfer</Link>}
      <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Every cell as the sheet has it</summary><div className="mt-2 space-y-1">{Object.entries(r.raw).map(([k, v]) => line(k, v))}</div></details>
    </div>
  ),
};

export function SoldInfoBoard({ rows }: { rows: SoldInfoView[] }) {
  const options = (pick: (r: SoldInfoView) => string) => [...new Set(rows.map(pick))];
  const withOptions = filters.map((f) => (f.id === "month" ? { ...f, options: options((r) => r.month ?? "No month") } : f.id === "agent" ? { ...f, options: options((r) => r.agent || "No agent").sort() } : f));
  // it opens on the newest month (by date sold); "Every month" is one click away
  const newest = rows.filter((r) => r.dateSold).sort((a, b) => b.dateSold!.localeCompare(a.dateSold!))[0]?.month ?? null;
  return (
    <Board rows={rows} search={(r) => `${r.plate} ${r.car} ${r.buyer} ${r.agent} ${r.owner} ${r.chassis} ${r.engine} ${r.liaison} ${r.remarks} ${r.daily} ${r.next}`} filters={withOptions} columns={columns}
      card={(r) => <div className="space-y-2">{unit(r)}<div className="flex flex-wrap items-center gap-2 text-sm"><Pill tone={STATE[r.state].tone}>{STATE[r.state].label}</Pill>{r.buyer && <span>{r.buyer}</span>}{r.dateSold && <span className="text-muted-foreground">{formatDate(r.dateSold)}</span>}</div>{orNote(r)}{r.state === "attention" && latest(r) && <p className="text-sm font-medium text-red-700 dark:text-red-300">{latest(r)}</p>}</div>}
      empty="No rows match." detail={detail} sorts={sorts} sortLabel="Newest row first" initial={newest ? { month: newest } : undefined} />
  );
}
