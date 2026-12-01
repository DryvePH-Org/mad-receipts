"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Check, Eye, EyeOff, Loader2, X } from "lucide-react";
import { Pill } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CLOSED_STATUSES, isOverdue, OPEN_STATUSES, stageOf, type Repair } from "@/lib/repairs/model";
import { REJECT_REASONS } from "@/lib/repairs/chain";
import { approveRepairsAction, rejectRepairsAction, updateRepairAction } from "./actions";

type Tab = "pending" | "open" | "closed";
const TABS: [Tab, string][] = [["pending", "Waiting for approval"], ["open", "Open"], ["closed", "Done and closed"]];
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" }) : "");

function Job({ r, today, canDecide }: { r: Repair; today: string; canDecide: boolean }) {
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ status: r.status ?? "", estTimeline: r.estTimeline ?? "", supplier: r.supplier ?? "", note: "", display: r.canDisplay ? "yes" : "no" });
  const late = isOverdue(r, today);
  const save = () => start(async () => {
    const res = await updateRepairAction(r.id, { canDisplay: (f.display === "yes") !== r.canDisplay ? f.display === "yes" : undefined, status: f.status !== r.status ? f.status : undefined, estTimeline: f.estTimeline !== (r.estTimeline ?? "") ? f.estTimeline : undefined, supplier: f.supplier !== (r.supplier ?? "") ? f.supplier : undefined, note: f.note || undefined });
    if (res.ok) { toast.success(res.message); setOpen(false); } else toast.error(res.error);
  });
  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{r.problem ?? "(no problem written)"}</span>
        {r.status && <Pill tone={stageOf(r) === "open" ? "amber" : stageOf(r) === "pending" ? "zinc" : stageOf(r) === "rejected" ? "red" : "emerald"}>{r.status}</Pill>}
        {r.approval === "approved" && stageOf(r) === "open" && <Pill tone={r.canDisplay ? "emerald" : "amber"}>{r.canDisplay ? "On display while repaired" : "Off display until done"}</Pill>}
        {late && <Pill tone="red">Late</Pill>}
        <span className="ml-auto text-muted-foreground">{r.supplier ? `${r.supplier}${r.company ? ` · ${r.company}` : ""}` : r.company ?? ""}{r.estTimeline ? ` · due ${/^\d{4}-/.test(r.estTimeline) ? day(r.estTimeline) : r.estTimeline}` : ""}</span>
      </div>
      {r.solution && <p className="mt-1 text-muted-foreground">{r.solution}</p>}
      {r.rejectReason && <p className="mt-1 text-red-700">Rejected: {r.rejectReason}</p>}
      {canDecide && r.approval === "approved" && (
        open ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-5">
            <select className="h-9 rounded-md border bg-background px-2" aria-label="Display" value={f.display} onChange={(e) => setF({ ...f, display: e.target.value })}>
              <option value="no">Off display until done</option><option value="yes">On display while repaired</option>
            </select>
            <select className="h-9 rounded-md border bg-background px-2" aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              {[...OPEN_STATUSES, ...CLOSED_STATUSES].map((s) => <option key={s}>{s}</option>)}
            </select>
            <Input aria-label="Due date or words" placeholder="Due (2026-11-25)" value={f.estTimeline} onChange={(e) => setF({ ...f, estTimeline: e.target.value })} />
            <Input aria-label="Who does it" placeholder="Supplier / person" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} />
            <Input aria-label="Note" placeholder="Add a note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
            <div className="flex gap-2 sm:col-span-5"><Button size="sm" disabled={busy} onClick={save}>{busy ? <Loader2 className="animate-spin" /> : null}Save</Button><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button></div>
          </div>
        ) : <Button size="sm" variant="outline" className="mt-2" onClick={() => setOpen(true)}>Update this job</Button>
      )}
    </li>
  );
}

function Report({ plate, jobs, today, canDecide, pending }: { plate: string; jobs: Repair[]; today: string; canDecide: boolean; pending: boolean }) {
  const [busy, start] = useTransition();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [show, setShow] = useState<boolean | null>(null); // while it is repaired: on display (true) or off display (false); a person chooses before approving
  const ids = jobs.map((j) => j.id);
  const first = jobs[0];
  const decide = (approve: boolean, canDisplay = false) => start(async () => {
    const res = approve ? await approveRepairsAction(ids, canDisplay) : await rejectRepairsAction(ids, reason);
    if (res.ok) toast.success(res.message); else toast.error(res.error);
  });
  const car = [first.ym, first.vehicle ?? first.brand].filter(Boolean).join(" ");
  return (
    <section className="rounded-xl ring-1 ring-foreground/10">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 text-sm">
        {first.unitId ? <Link href={`/documents/${plate}`} className="font-semibold underline-offset-2 hover:underline">{plate}</Link> : <span className="font-semibold">{plate}</span>}
        {car && <span className="text-muted-foreground">{car}</span>}
        {!first.unitId && <Pill tone="zinc">Not in Car documents</Pill>}
        {first.reportedBy && pending && <span className="text-muted-foreground">reported by {first.reportedBy}</span>}
        {pending && canDecide && (
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {rejecting ? (
              <>
                {REJECT_REASONS.map((r) => <button key={r} type="button" className={`rounded-full px-2.5 py-1 text-xs ring-1 ${reason === r ? "bg-foreground text-background ring-foreground" : "ring-foreground/15 hover:bg-muted"}`} onClick={() => setReason(r)}>{r}</button>)}
                <Input aria-label="Reason for rejecting" className="h-8 w-48" placeholder="Or type the reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                <Button size="sm" variant="destructive" disabled={busy || !reason.trim()} onClick={() => decide(false)}>{busy ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button>
              </>
            ) : (
              <>
                <span className="text-xs text-muted-foreground">While it is repaired:</span>
                <span className="inline-flex overflow-hidden rounded-md ring-1 ring-foreground/15" role="radiogroup" aria-label="While it is repaired">
                  <button type="button" role="radio" aria-checked={show === true} className={`flex items-center gap-1 px-2.5 py-1 text-xs ${show === true ? "bg-emerald-600 text-white" : "hover:bg-muted"}`} onClick={() => setShow(true)}><Eye className="size-3.5" aria-hidden />Keep on display</button>
                  <button type="button" role="radio" aria-checked={show === false} className={`flex items-center gap-1 border-l px-2.5 py-1 text-xs ${show === false ? "bg-amber-600 text-white" : "hover:bg-muted"}`} onClick={() => setShow(false)}><EyeOff className="size-3.5" aria-hidden />Take off display</button>
                </span>
                <Button size="sm" disabled={busy || show === null} onClick={() => decide(true, show === true)}>{busy ? <Loader2 className="animate-spin" /> : <Check />}Approve</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(true)}>Reject</Button>
              </>
            )}
          </span>
        )}
      </header>
      <ul className="divide-y">{jobs.map((j) => <Job key={j.id} r={j} today={today} canDecide={canDecide} />)}</ul>
    </section>
  );
}

export function RepairsBoard({ repairs, today, canDecide }: { repairs: Repair[]; today: string; canDecide: boolean }) {
  const [tab, setTab] = useState<Tab>(repairs.some((r) => r.approval === "pending") ? "pending" : "open");
  const [q, setQ] = useState("");
  const [offOnly, setOffOnly] = useState(false);
  const openJobs = repairs.filter((r) => stageOf(r) === "open");
  const off = new Set(openJobs.filter((r) => !r.canDisplay).map((r) => r.plate));
  const onShow = new Set(openJobs.filter((r) => r.canDisplay && !off.has(r.plate)).map((r) => r.plate));
  const late = new Set(openJobs.filter((r) => isOverdue(r, today)).map((r) => r.plate));
  const counts = useMemo(() => ({ pending: repairs.filter((r) => stageOf(r) === "pending").length, open: repairs.filter((r) => stageOf(r) === "open").length, closed: repairs.filter((r) => ["closed", "rejected"].includes(stageOf(r))).length }), [repairs]);
  const shown = useMemo(() => {
    const want = q.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const mine = repairs.filter((r) => (tab === "closed" ? ["closed", "rejected"].includes(stageOf(r)) : stageOf(r) === tab) && (!offOnly || tab !== "open" || off.has(r.plate)) && (!want || r.plate.includes(want) || (r.problem ?? "").toUpperCase().includes(q.toUpperCase().trim())));
    const by = new Map<string, Repair[]>();
    for (const r of mine) { const k = `${r.plate}|${r.key?.replace(/-\d+(-u\d+)?$/, "") ?? r.id}`; (by.get(k) ?? by.set(k, []).get(k)!).push(r); }
    return [...by.values()];
  }, [repairs, tab, q, offOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  const tile = (label: string, n: number, hint: string, tone: string, go?: () => void) => (
    <button type="button" onClick={go} disabled={!go} className="rounded-xl p-3 text-left ring-1 ring-foreground/10 enabled:hover:bg-muted">
      <p className="text-xs text-muted-foreground">{label}</p><p className={`text-2xl font-semibold tabular-nums ${tone}`}>{n}</p><p className="text-xs text-muted-foreground">{hint}</p>
    </button>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tile("Waiting for approval", counts.pending, "reports to decide", counts.pending ? "text-amber-700 dark:text-amber-300" : "", () => setTab("pending"))}
        {tile("Off display", off.size, "cars not shown until repaired", off.size ? "text-amber-700 dark:text-amber-300" : "", () => { setTab("open"); setOffOnly(true); })}
        {tile("On display while repaired", onShow.size, "cars still for sale", "text-emerald-700 dark:text-emerald-300", () => { setTab("open"); setOffOnly(false); })}
        {tile("Late", late.size, "cars with a job past its due date", late.size ? "text-red-700 dark:text-red-300" : "")}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {TABS.map(([t, label]) => <Button key={t} size="sm" variant={tab === t ? "default" : "outline"} onClick={() => setTab(t)}>{label} ({counts[t]})</Button>)}
        {tab === "open" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={offOnly} onChange={(e) => setOffOnly(e.target.checked)} />Off display only</label>}
        <Input aria-label="Search repairs" className="h-9 w-full sm:ml-auto sm:w-56" placeholder="Search plate or problem" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!shown.length ? <p className="text-sm text-muted-foreground">Nothing here.</p> : (
        <div className="space-y-4">{shown.map((jobs) => <Report key={jobs[0].id} plate={jobs[0].plate} jobs={jobs} today={today} canDecide={canDecide} pending={tab === "pending"} />)}</div>
      )}
    </div>
  );
}
