import { Suspense } from "react";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { PageSkeleton } from "@/components/shared/page-skeleton";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/lib/auth";
import { SOLD_INFO_SHEET_ID, sheetUrl } from "@/lib/dashboard/sheets";
import { loadSoldInfo } from "@/lib/soldinfo/copy-server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopySoldInfoButton } from "./copy-button";
import { SoldSheetRequests } from "./requests-list";
import { SoldSheetSendForm } from "./send-form";
import { SoldInfoBoard } from "./sold-info-board";

export default function SoldInfoPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Sold information" description="The SOLD INFORMATION sheet's SOLD - FOR TRANSFER tab, as MAD copied it: every sold car, its buyer and how far its transfer got. The sheet grokbot keeps the sheet; MAD reads it. Open a row for its details and the car's Sale and transfer." />
      <Suspense fallback={<PageSkeleton />}><Content /></Suspense>
    </div>
  );
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }) : null);

async function Content() {
  await requireModule("soldinfo");
  const data = await loadSoldInfo().catch(() => null);
  const toCheck = data?.rows.filter((r) => r.problems.length).length ?? 0;
  const attention = data?.rows.filter((r) => r.state === "attention").length ?? 0;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted p-3 text-sm">
        <p className="min-w-0 flex-1">{data === null ? "MAD could not read its copy of the sheet (has migration 83 been applied?)." : data.copiedAt ? `Copied ${when(data.copiedAt)}: ${data.rows.length} rows.` : "Not copied yet: press the button."}</p>
        <Button type="button" size="sm" variant="ghost" nativeButton={false} render={<a href={sheetUrl(SOLD_INFO_SHEET_ID)} target="_blank" rel="noreferrer" />}><ExternalLink /> Open the sheet</Button>
        <CopySoldInfoButton />
      </div>
      {attention > 0 && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-950 dark:bg-red-500/10 dark:text-red-100">{attention} {attention === 1 ? "row is" : "rows are"} red in the sheet: needs attention. Filter by Status, Needs attention: each shows its latest remarks.</p>}
      {toCheck > 0 && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-500/10 dark:text-amber-100">{toCheck} {toCheck === 1 ? "row has" : "rows have"} a value that could not be read (a plate, a price or a date). Filter by To check to see them, and fix them in the sheet.</p>}
      <Card>
        <CardHeader><CardTitle>Send papers to the sheet grokbot</CardTitle></CardHeader>
        <CardContent className="space-y-6">
          <p className="text-sm text-muted-foreground">Instead of the grokbot&apos;s Telegram chat: choose what happened, add the photos and what you know, and send. The grokbot writes the SOLD INFORMATION sheet as before; its answer shows here and MAD copies the sheet again.</p>
          <SoldSheetSendForm />
          <div className="space-y-2"><h3 className="text-sm font-medium">Sent lately</h3><SoldSheetRequests /></div>
        </CardContent>
      </Card>
      {data && data.rows.length > 0 && <SoldInfoBoard rows={data.rows} />}
    </div>
  );
}
