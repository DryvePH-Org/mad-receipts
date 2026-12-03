"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Bot, Loader2, Send, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Pill, type Tone } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { ChatLine } from "@/lib/soldinfo/chat";
import type { Difference } from "@/lib/soldinfo/chat-plan";
import { CORRECTABLE_LABEL } from "@/lib/soldinfo/request-plan";
import { formatDate } from "@/lib/dates";
import { pesoAmount } from "@/lib/rules/money";
import { sendSheetMessageAction, setSalesAgentAction, settleDifferenceAction } from "../../sold-info/actions";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  waiting: { label: "Waiting for the grokbot", tone: "zinc" }, sent: { label: "With the grokbot", tone: "blue" },
  done: { label: "Done", tone: "emerald" }, failed: { label: "Not done", tone: "red" },
};
const when = (iso: string) => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const shown = (d: Difference, side: "sheet" | "mad") => { const v = d[side]; if (!v) return "—"; return d.field === "agreed_price" ? pesoAmount(Number(v), 2) : d.field === "date_sold" ? formatDate(v) : v; };
const HINTS = ["Check the date sold against the deed.", "Read the CR again: the owner's name looks wrong.", "This row is under the wrong month: move it to the month it was sold."];

/**
 * The car's conversation with the SOLD INFORMATION sheet grokbot: what Gold Aces sent by itself and what people asked, each with the grokbot's answer.
 * Documentation and the Admins can write to it, choose the sale's agent, and settle where the sheet and Gold Aces differ.
 */
export function SheetChat({ plate, lines, agents, agent, diffs, canEdit }: { plate: string; lines: ChatLine[]; agents: string[]; agent: string | null; diffs: Difference[]; canEdit: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState(agent ?? "");
  const run = (f: () => Promise<{ ok: boolean; message: string }>, after?: () => void) => start(async () => {
    const r = await f();
    if (r.ok) { toast.success(r.message); after?.(); router.refresh(); } else toast.error(r.message);
  });
  const names = [...new Set([...(agent ? [agent] : []), ...agents])];
  return (
    <Card id="sheet-chat">
      <CardHeader><CardTitle className="flex items-center gap-2"><Bot className="size-5" aria-hidden /> The sheet grokbot</CardTitle></CardHeader>
      <CardContent className="space-y-5 text-sm">
        <p className="text-muted-foreground">It writes this car&apos;s row of SOLD INFORMATION. Gold Aces tells it each step by itself; when it did not answer or wrote something wrong, tell it here.</p>

        {diffs.length > 0 && (
          <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-950 dark:bg-amber-500/10 dark:text-amber-100">
            <p className="font-medium">The sheet and Gold Aces say different things</p>
            <ul className="space-y-2">
              {diffs.map((d) => (
                <li key={d.field} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-28 font-medium">{CORRECTABLE_LABEL[d.field]}</span>
                  <span>Sheet: <b>{shown(d, "sheet")}</b></span><span>Gold Aces: <b>{shown(d, "mad")}</b></span>
                  {canEdit && <span className="flex flex-wrap gap-2">
                    {d.sheet && <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => settleDifferenceAction(plate, d.field, "sheet"))}>The sheet is right</Button>}
                    {d.mad && <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => settleDifferenceAction(plate, d.field, "mad"))}>Gold Aces is right: fix the sheet</Button>}
                  </span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {canEdit && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5"><Label htmlFor="sheet-agent">Sales agent of this sale</Label>
              <NativeSelect id="sheet-agent" className="w-48" value={chosen} onChange={(e) => setChosen(e.target.value)}><option value="">Choose…</option>{names.map((n) => <option key={n} value={n}>{n}</option>)}</NativeSelect>
            </div>
            <Button variant="outline" disabled={busy || !chosen || chosen === agent} onClick={() => run(() => setSalesAgentAction(plate, chosen))}>Save and tell the sheet</Button>
          </div>
        )}

        <ol className="space-y-3" aria-label="The conversation with the sheet grokbot">
          {lines.length === 0 && <li className="text-muted-foreground">Nothing sent to the sheet grokbot for this car yet.</li>}
          {lines.map((l) => {
            const st = STATUS[l.status] ?? STATUS.waiting;
            return (
              <li key={l.id} className="space-y-1.5">
                <div className="flex gap-2">
                  <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2">
                    <p className="text-xs text-muted-foreground">{l.who ?? "Gold Aces, by itself"} · {when(l.at)}</p>
                    <p className="whitespace-pre-wrap break-words">{l.text}</p>
                  </div>
                </div>
                <div className="flex gap-2 pl-6">
                  <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1 space-y-1 rounded-lg px-3 py-2 ring-1 ring-foreground/10">
                    <Pill tone={st.tone}>{st.label}</Pill>
                    {l.reply && <p className="whitespace-pre-wrap break-words">{l.reply}</p>}
                    {l.flags.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-amber-800 dark:text-amber-200">{l.flags.map((f) => <li key={f}>{f}</li>)}</ul>}
                    {l.error && <p className="text-destructive">{l.error}</p>}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>

        {canEdit && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => sendSheetMessageAction(plate, text), () => setText("")); }}>
            <Label htmlFor="sheet-message">Tell the grokbot</Label>
            <textarea id="sheet-message" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={1000} placeholder="e.g. The date sold is 11/26/2026, not 11/27. Please fix W373."
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            <div className="flex flex-wrap items-center gap-2">
              {HINTS.map((h) => <button key={h} type="button" className="rounded-full px-2.5 py-1 text-xs ring-1 ring-foreground/15 hover:bg-muted" onClick={() => setText(h)}>{h}</button>)}
              <Button type="submit" className="ml-auto" disabled={busy || text.trim().length < 3}>{busy ? <Loader2 className="animate-spin" /> : <Send />} Send</Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
