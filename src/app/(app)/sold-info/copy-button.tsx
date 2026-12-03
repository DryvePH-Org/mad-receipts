"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DatabaseBackup, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copySoldInfoAction } from "./actions";

/** Copies the SOLD INFORMATION sheet's SOLD - FOR TRANSFER tab into Gold Aces. */
export function CopySoldInfoButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await copySoldInfoAction();
      if (!r.ok) toast.error(r.message);
      else toast.success([
        r.unchanged ? `The sheet has not changed since the last copy (${r.rows} rows).` : `Copied ${r.rows} rows from the sheet.`,
        r.rowsToCheck ? `${r.rowsToCheck} ${r.rowsToCheck === 1 ? "row has" : "rows have"} something to check.` : "",
        r.colorsKnown ? "" : "The row colours could not be read yet (the Apps Script needs its new version), so every row shows as open.",
      ].filter(Boolean).join(" "), { duration: 8000 });
    } catch { toast.error("The connection dropped. Press the button again."); }
    setBusy(false); router.refresh();
  }
  return (
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
      {busy ? <Loader2 className="animate-spin" /> : <DatabaseBackup />} {busy ? "Copying…" : "Copy from the sheet now"}
    </Button>
  );
}
