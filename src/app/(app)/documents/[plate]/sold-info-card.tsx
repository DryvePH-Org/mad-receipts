import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Pill, type Tone } from "@/components/shared/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { rowLink, SOLD_INFO_SHEET_ID } from "@/lib/dashboard/sheets";
import { soldInfoOf, type SoldInfoView } from "@/lib/soldinfo/copy-server";
import { SOLD_INFO_TAB_GID } from "@/lib/soldinfo/parse";
import { loadSheetChat, madSalesAgent, salesAgents, sheetVsMad } from "@/lib/soldinfo/chat";
import { SheetChat } from "./sheet-chat";
import { pesoAmount } from "@/lib/rules/money";

const STATE: Record<SoldInfoView["state"], { label: string; tone: Tone }> = {
  open: { label: "In process", tone: "zinc" }, transferred: { label: "Transferred CR back", tone: "amber" }, released: { label: "Released to client", tone: "emerald" }, attention: { label: "Needs attention", tone: "red" },
};
const peso = (n: number) => pesoAmount(n, 2);

/**
 * The car's row of the SOLD INFORMATION sheet (SOLD - FOR TRANSFER), as MAD last copied it, and what MAD sent the sheet grokbot for it. Nothing is typed here:
 * approving the OUT documents, the transfer papers being read and marking the originals released send the grokbot what it needs by themselves.
 */
export async function SoldInfoCard({ plate, canEdit = false, ...loaded }: { plate: string; /** Documentation and the Admins: talk to the sheet grokbot, set the sales agent */ canEdit?: boolean;
  /** already read by the page (sheets-section.tsx), so they are not read twice */ rows?: SoldInfoView[]; diffs?: Awaited<ReturnType<typeof sheetVsMad>> }) {
  const [rows, lines, diffs, agent, agents] = await Promise.all([
    loaded.rows ?? soldInfoOf(plate).catch(() => []), loadSheetChat(plate).catch(() => []), loaded.diffs ?? sheetVsMad(plate).catch(() => []),
    madSalesAgent(plate).catch(() => null), canEdit ? salesAgents().catch(() => []) : Promise.resolve([]),
  ]);
  return (
    <>
    {rows.length > 0 && (
    <Card id="sold-info">
      <CardHeader><CardTitle className="flex flex-wrap items-center gap-3">From the SOLD INFORMATION sheet {rows.map((r) => <Pill key={r.rowNo} tone={STATE[r.state].tone}>{STATE[r.state].label}</Pill>)}</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        {rows.map((r) => (
          <div key={r.rowNo} className="space-y-1.5">
            <p className="text-muted-foreground">Row {r.rowNo}{r.month ? ` (${r.month})` : ""}{r.agent ? `, sold by ${r.agent}` : ""}.</p>
            <p><b>{r.buyer || "No buyer written"}</b>{r.dateSold ? ` · ${formatDate(r.dateSold)}` : ""}{r.agreedPrice !== null ? ` · ${peso(r.agreedPrice)}` : ""}</p>
            {(r.owner || r.crOffice) && <p className="text-muted-foreground">CR owner {r.owner || "—"}{r.crOffice ? `, ${r.crOffice}` : ""}{r.latestOr ? `; OR valid until ${r.latestOr}` : ""}</p>}
            {r.state === "attention" && <p className="rounded-md bg-red-50 px-2 py-1 font-medium text-red-900 dark:bg-red-500/10 dark:text-red-100">Needs attention: {r.remarks || r.needToDo || r.daily || "no remarks written in the sheet"}</p>}
            {/* the newest notes after that (a row that needs attention already shows its latest remarks above) */}
            {(r.state === "attention" ? [r.needToDo, r.daily, r.next] : [r.next, r.daily, r.remarks, r.needToDo]).filter((t) => !!t && !(r.state === "attention" && t === r.remarks)).slice(0, 2).map((t) => <p key={t} className="rounded-md bg-muted px-2 py-1">{t}</p>)}
            {r.problems.length > 0 && <p className="text-amber-700 dark:text-amber-300">To check in the sheet: {r.problems.join("; ")}</p>}
          </div>
        ))}
        <div className="flex flex-wrap gap-3">
          <Link href="/sold-info" className="text-primary underline underline-offset-2">Sold information</Link>
          {rowLink(SOLD_INFO_SHEET_ID, SOLD_INFO_TAB_GID, rows[0].rowNo) && <a href={rowLink(SOLD_INFO_SHEET_ID, SOLD_INFO_TAB_GID, rows[0].rowNo)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline underline-offset-2"><ExternalLink className="size-3.5" /> Open the row in the sheet</a>}
        </div>
      </CardContent>
    </Card>
    )}
    {(rows.length > 0 || lines.length > 0 || canEdit) && <SheetChat plate={plate} lines={lines} agents={agents} agent={agent} diffs={diffs} canEdit={canEdit} />}
    </>
  );
}
