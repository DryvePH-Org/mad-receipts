"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DatabaseBackup, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CopiedSheet } from "@/lib/dashboard/copy-plan";
import { copySheetAction } from "./copy-actions";

/** Copies the Buy or Sell sheet into Gold Aces' database, six tabs per step, showing how far it is; a tab that fails is reported and left out of the rest. */
export function CopySheetButton({ sheet }: { sheet: CopiedSheet }) {
  const router = useRouter();
  const [progress, setProgress] = useState<string | null>(null);

  async function run() {
    let since: number | null = null;
    const skip: string[] = [];
    let done = 0, rows = 0, same = 0, problems = 0;
    try {
      for (let guard = 0; guard < 60; guard++) {
        setProgress(done + same ? `Copying… ${done + same} tabs done` : "Copying…");
        const r = await copySheetAction(sheet, since, skip);
        since = r.since;
        if (!r.ok) { toast.error(r.message ?? "Could not copy the sheet."); break; }
        done += r.copied; rows += r.rows; same += r.unchanged; problems += r.problems;
        for (const f of r.failed) { skip.push(f.tab); toast.error(`${f.tab}: ${f.error}`); }
        if (r.remaining === 0 || (r.copied === 0 && r.unchanged === 0 && r.failed.length === 0)) {
          const parts = [done ? `Copied ${done} ${done === 1 ? "tab" : "tabs"} (${rows} rows) into the database.` : "", same ? `${same} ${same === 1 ? "tab has" : "tabs have"} not changed since the last copy.` : "", problems ? `${problems} ${problems === 1 ? "row was" : "rows were"} kept with something to check.` : ""].filter(Boolean);
          toast.success(parts.join(" ") || "Everything is already copied.", { duration: problems ? 10_000 : 4000 });
          break;
        }
      }
    } catch { toast.error("The connection dropped. What was copied is saved: press the button again to finish."); }
    setProgress(null); router.refresh();
  }

  return (
    <Button type="button" size="sm" variant="outline" disabled={progress !== null} onClick={() => void run()}>
      {progress !== null ? <Loader2 className="animate-spin" /> : <DatabaseBackup />} {progress ?? "Copy from the sheet now"}
    </Button>
  );
}
