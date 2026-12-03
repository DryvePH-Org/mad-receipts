"use server";

import { revalidatePath, updateTag } from "next/cache";
import { requireModule } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { PAYMENTS_TAG, syncPaymentSheets } from "@/lib/payments/sync";

export interface RefreshStep { ok: boolean; since: number; copied: number; rows: number; unchanged: number; /** rows kept with something to check */ problems: number; remaining: number; /** cars whose status followed the sheet in this step */ cars: string[]; failed: { tab: string; error: string }[]; message?: string }

/**
 * The Super Admin copies the payments sheet into Gold Aces now, four tabs per step (the page calls this again until nothing remains, so no request is long).
 * `since` (null on the first call, then the one returned) is when the refresh began: every tab not copied since then is still to do; `skip` are the tabs that already failed in this refresh.
 */
export async function refreshPaymentsAction(sinceIn: number | null, skip: string[]): Promise<RefreshStep> {
  const user = await requireModule("dash_payments");
  if (!isAdmin(user.role)) return { ok: false, since: Date.now(), copied: 0, rows: 0, unchanged: 0, problems: 0, remaining: 0, cars: [], failed: [], message: "Only the Super Admin and the Admins copy the sheet." };
  const since = sinceIn ?? Date.now(); // the server's clock starts the refresh, so a different clock on the phone or laptop cannot confuse it
  try {
    const r = await syncPaymentSheets({ since, skip, maxTabs: 4 });
    if (r.skipped) return { ok: false, since, copied: 0, rows: 0, unchanged: 0, problems: 0, remaining: 0, cars: [], failed: [], message: `Not copied: ${r.skipped}.` };
    if (r.copied.length) updateTag(PAYMENTS_TAG); // the person who copied sees the new numbers at once
    if (r.remaining === 0 || r.copied.length) revalidatePath("/dashboard/payments");
    return { ok: true, since, copied: r.copied.length, rows: r.copied.reduce((n, c) => n + c.rows, 0), unchanged: r.unchanged, problems: r.copied.reduce((n, c) => n + c.problems, 0), remaining: r.remaining, cars: r.carStates.map((c) => `${c.plate}: ${c.from ?? "no status"} → ${c.to}`), failed: r.failed };
  } catch (e) { return { ok: false, since, copied: 0, rows: 0, unchanged: 0, problems: 0, remaining: 0, cars: [], failed: [], message: e instanceof Error ? e.message : "Could not copy the sheet." }; }
}
