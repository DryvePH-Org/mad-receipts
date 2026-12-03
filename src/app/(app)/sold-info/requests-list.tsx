import { Pill, type Tone } from "@/components/shared/status-badge";
import { KIND_LABEL } from "@/lib/soldinfo/request-plan";
import { loadSoldSheetRequests } from "@/lib/soldinfo/requests";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  waiting: { label: "Waiting for the grokbot", tone: "zinc" }, sent: { label: "With the grokbot", tone: "blue" },
  done: { label: "Written in the sheet", tone: "emerald" }, failed: { label: "Not written", tone: "red" },
};
const when = (iso: string) => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });

/** What was sent to the sheet grokbot and what it answered: the summary, what to check, or why it could not. Newest first. */
export async function SoldSheetRequests({ plate, limit = 10 }: { plate?: string; limit?: number }) {
  const rows = await loadSoldSheetRequests(plate, limit).catch(() => []);
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing sent to the sheet grokbot from Gold Aces yet{plate ? " for this car" : ""}.</p>;
  return (
    <ul className="space-y-3">
      {rows.map((r) => {
        const st = STATUS[r.status] ?? STATUS.waiting;
        return (
          <li key={r.id} className="space-y-1.5 rounded-lg p-3 text-sm ring-1 ring-foreground/10">
            <div className="flex flex-wrap items-center gap-2"><Pill tone={st.tone}>{st.label}</Pill><span className="font-medium">{plate ? KIND_LABEL[r.kind] : `${r.plate} · ${KIND_LABEL[r.kind]}`}</span><span className="text-xs text-muted-foreground">{when(r.createdAt)}{r.by ? ` by ${r.by}` : ""} · {r.files} photo{r.files === 1 ? "" : "s"}</span></div>
            {r.summary && <p>{r.summary}</p>}
            {r.flags.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-amber-800 dark:text-amber-200">{r.flags.map((f) => <li key={f}>{f}</li>)}</ul>}
            {r.error && <p className="text-destructive">{r.error}</p>}
          </li>
        );
      })}
    </ul>
  );
}
