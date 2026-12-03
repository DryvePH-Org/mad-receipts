import { Suspense } from "react";
import { Pill, type Tone } from "@/components/shared/status-badge";
import { Card } from "@/components/ui/card";
import { soldInfoOf, type SoldInfoView } from "@/lib/soldinfo/copy-server";
import { sheetVsMad } from "@/lib/soldinfo/chat";
import type { Transfer } from "@/lib/transfers/model";
import { SheetPaymentsCard } from "./sheet-payments-card";
import { SoldInfoCard } from "./sold-info-card";

const STATE: Record<SoldInfoView["state"], { label: string; tone: Tone }> = {
  open: { label: "In process", tone: "zinc" }, transferred: { label: "Transferred CR back", tone: "amber" }, released: { label: "Released to client", tone: "emerald" }, attention: { label: "Needs attention", tone: "red" },
};
const PAID: Record<NonNullable<Transfer["paymentStatus"]>, { label: string; tone: Tone }> = {
  paid: { label: "Fully paid", tone: "emerald" }, loan_released: { label: "Loan released", tone: "emerald" }, partial: { label: "Partly paid", tone: "amber" }, unpaid: { label: "Unpaid", tone: "zinc" },
};

/**
 * What the sheets say about this car's sale, folded under one line on the Sale and transfer tab: the payments from the passbook (Super Admin), the SOLD INFORMATION
 * row and the sheet grokbot. It opens by itself when the sheet marks the car as needing attention or the sheet and MAD disagree, so that is never hidden.
 * A link to a part of it (#sold-info, #sheet-chat) opens it too (tab-bar.tsx).
 */
export async function SheetsSection({ plate, sale, payments, soldInfo, canEdit = false }: { plate: string; sale: Transfer | null; payments: boolean; soldInfo: boolean; canEdit?: boolean }) {
  if (!payments && !soldInfo) return null;
  const [rows, diffs] = soldInfo ? await Promise.all([soldInfoOf(plate).catch(() => []), sheetVsMad(plate).catch(() => [])]) : [[], []];
  const attention = rows.some((r) => r.state === "attention") || diffs.length > 0;
  const paid = payments && sale?.paymentStatus ? PAID[sale.paymentStatus] : null;
  return (
    <Card id="sheets" className="gap-0 py-0">
      <details className="group" open={attention}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 p-4 font-heading text-base font-medium">From the sheets
          {sale?.buyer && <span className="text-sm font-normal text-muted-foreground">{sale.buyer}</span>}
          {paid && <Pill tone={paid.tone}>{paid.label}</Pill>}
          {rows.map((r) => <Pill key={r.rowNo} tone={STATE[r.state].tone}>{STATE[r.state].label}</Pill>)}
          {diffs.length > 0 && <Pill tone="amber">The sheet and MAD differ</Pill>}
          <span className="ml-auto text-xs font-normal text-muted-foreground group-open:hidden">Show</span>
        </summary>
        <div className="space-y-6 px-4 pb-4">
          {payments && <Suspense fallback={null}><SheetPaymentsCard plate={plate} /></Suspense>}
          {soldInfo && <Suspense fallback={null}><SoldInfoCard plate={plate} canEdit={canEdit} rows={rows} diffs={diffs} /></Suspense>}
        </div>
      </details>
    </Card>
  );
}
