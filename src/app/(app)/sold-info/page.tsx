import { Suspense } from "react";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { PageSkeleton } from "@/components/shared/page-skeleton";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { SOLD_INFO_SHEET_ID, sheetUrl } from "@/lib/dashboard/sheets";
import { loadSoldInfo } from "@/lib/soldinfo/copy-server";
import { CopySoldInfoButton } from "./copy-button";
import { SoldInfoBoard } from "./sold-info-board";

export default function SoldInfoPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Sold information" description="The SOLD INFORMATION sheet's SOLD - FOR TRANSFER tab, as Gold Aces copied it: every sold car, its buyer and how far its transfer got. The sheet grokbot keeps the sheet; Gold Aces reads it. Open a row for its details and the car's Sale and transfer." />
      <Suspense fallback={<PageSkeleton />}><Content /></Suspense>
    </div>
  );
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }) : null);

async function Content() {
  const user = await requireModule("soldinfo");
  const data = await loadSoldInfo().catch(() => null);
  const toCheck = data?.rows.filter((r) => r.problems.length).length ?? 0;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted p-3 text-sm">
        <p className="min-w-0 flex-1">{data === null ? "Gold Aces could not read its copy of the sheet (has migration 83 been applied?)." : data.copiedAt ? `Copied ${when(data.copiedAt)}: ${data.rows.length} rows.` : `Not copied yet: ${isAdmin(user.role) ? "press the button" : "ask an Admin to copy it"}.`}</p>
        <Button type="button" size="sm" variant="ghost" nativeButton={false} render={<a href={sheetUrl(SOLD_INFO_SHEET_ID)} target="_blank" rel="noreferrer" />}><ExternalLink /> Open the sheet</Button>
        {isAdmin(user.role) && <CopySoldInfoButton />}
      </div>
      {toCheck > 0 && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-500/10 dark:text-amber-100">{toCheck} {toCheck === 1 ? "row has" : "rows have"} a value that could not be read (a plate, a price or a date). Filter by To check to see them, and fix them in the sheet.</p>}
      {data && data.rows.length > 0 && <SoldInfoBoard rows={data.rows} />}
    </div>
  );
}
