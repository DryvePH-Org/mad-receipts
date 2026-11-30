"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { refreshPaymentsAction } from "./actions";

/** Copies every tab of the payments sheet, four per step, showing how far it is; a tab that fails is reported and left out of the rest. */
export function RefreshPayments() {
  const router = useRouter();
  const [progress, setProgress] = useState<string | null>(null);

  async function run() {
    let since: number | null = null;
    const skip: string[] = [];
    let done = 0, rows = 0, same = 0, problems = 0;
    const cars: string[] = [];
    try {
      for (let guard = 0; guard < 40; guard++) {
        setProgress(done + same ? `Copying… ${done + same} tabs done` : "Copying…");
        const r = await refreshPaymentsAction(since, skip);
        since = r.since;
        if (!r.ok) { toast.error(r.message ?? "Could not copy the sheet."); break; }
        done += r.copied; rows += r.rows; same += r.unchanged; problems += r.problems; cars.push(...r.cars);
        for (const f of r.failed) { skip.push(f.tab); toast.error(`${f.tab}: ${f.error}`); }
        if (r.remaining === 0 || (r.copied === 0 && r.unchanged === 0 && r.failed.length === 0)) { toast.success(done || same ? `${done ? `Copied ${done} ${done === 1 ? "tab" : "tabs"} (${rows} rows).` : ""}${same ? ` ${same} ${same === 1 ? "tab has" : "tabs have"} not changed.` : ""}${problems ? ` ${problems} ${problems === 1 ? "row was" : "rows were"} kept with something to check.` : ""}${cars.length ? ` ${cars.length} car ${cars.length === 1 ? "status" : "statuses"} updated from the sales: ${cars.slice(0, 6).join(", ")}${cars.length > 6 ? "…" : ""}.` : ""}` : "Everything is already copied.", { duration: cars.length ? 12_000 : 4000 }); break; }
      }
    } catch { toast.error("The connection dropped. What was copied is saved: press the button again to finish."); }
    setProgress(null); router.refresh();
  }

  return (
    <Button type="button" size="sm" variant="outline" disabled={progress !== null} onClick={() => void run()}>
      {progress !== null ? <Loader2 className="animate-spin" /> : <RefreshCw />} {progress ?? "Copy from the sheet now"}
    </Button>
  );
}
