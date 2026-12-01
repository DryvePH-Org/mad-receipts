"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DatabaseBackup, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copyPriceListAction } from "./actions-pricelist";

/** Copies the MAD PRICE LIST's INVENTORY 2026 tab into MAD and brings the Data check up to date; no car is changed. */
export function CopyPriceListButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await copyPriceListAction();
      if (!r.ok) toast.error(r.message);
      else toast.success([
        r.unchanged ? `The price list has not changed since the last copy (${r.rows} cars).` : `Copied ${r.rows} cars from the price list.`,
        r.rowsToCheck ? `${r.rowsToCheck} ${r.rowsToCheck === 1 ? "row has" : "rows have"} a value that could not be read.` : "",
        r.fromSheet ? `${r.fromSheet} ${r.fromSheet === 1 ? "price or car was" : "prices or cars were"} taken from the sheet.` : "",
        r.added ? `${r.added} new ${r.added === 1 ? "thing" : "things"} to check.` : "No new differences.",
        r.closed ? `${r.closed} ${r.closed === 1 ? "difference is" : "differences are"} gone and closed.` : "",
        `${r.open} open in the Data check.`,
      ].filter(Boolean).join(" "), { duration: 10_000 });
    } catch { toast.error("The connection dropped. Press the button again."); }
    setBusy(false); router.refresh();
  }
  return (
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
      {busy ? <Loader2 className="animate-spin" /> : <DatabaseBackup />} {busy ? "Copying…" : "Copy from the price list now"}
    </Button>
  );
}
