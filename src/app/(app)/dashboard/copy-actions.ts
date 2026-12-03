"use server";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { copySheet, type CopiedSheet } from "@/lib/dashboard/copy";

export interface CopyStep { ok: boolean; since: number; copied: number; rows: number; unchanged: number; /** rows kept with something to check */ problems: number; remaining: number; failed: { tab: string; error: string }[]; message?: string }

/**
 * Copies the Buy or Sell sheet into Gold Aces' tables now (purchases and holds; sold rows and leads), a few tabs at a time (the button calls this again until nothing remains, so no request is long).
 * `since` (null on the first call, then the one returned) is when the copy began; `skip` are the tabs that already failed in it.
 */
export async function copySheetAction(sheet: CopiedSheet, sinceIn: number | null, skip: string[]): Promise<CopyStep> {
  if (sheet !== "buy" && sheet !== "sell") return { ok: false, since: Date.now(), copied: 0, rows: 0, unchanged: 0, problems: 0, remaining: 0, failed: [], message: "Unknown sheet." };
  const user = await requireModule(sheet === "buy" ? "dash_buy" : "dash_sell");
  if (!isAdmin(user.role)) return { ok: false, since: Date.now(), copied: 0, rows: 0, unchanged: 0, problems: 0, remaining: 0, failed: [], message: "Only the Super Admin and the Admins copy the sheet." };
  const since = sinceIn ?? Date.now(); // the server's clock starts the copy
  try {
    const r = await copySheet(sheet, { since, skip, maxTabs: 6 });
    // the Sold tabs move the cars: Car Inventory's status and each car's sale record follow them (as the AR bot left them)
    if (sheet === "sell" && r.remaining === 0) { await (await import("@/lib/sales/sold-follow-server")).followSoldTabs({ apply: true }).catch((e) => console.warn(`[sold-follow] ${e instanceof Error ? e.message : "failed"}`)); revalidatePath("/cars"); revalidatePath("/deals"); }
    if (r.remaining === 0 || r.copied.length) revalidatePath(`/dashboard/${sheet}`);
    return { ok: true, since, copied: r.copied.length, rows: r.copied.reduce((n, c) => n + c.rows, 0), unchanged: r.unchanged, problems: r.copied.reduce((n, c) => n + c.problems, 0), remaining: r.remaining, failed: r.failed };
  } catch (e) { return { ok: false, since, copied: 0, rows: 0, unchanged: 0, problems: 0, remaining: 0, failed: [], message: e instanceof Error ? e.message : "Could not copy the sheet." }; }
}
