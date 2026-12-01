"use server";

import { revalidatePath, updateTag } from "next/cache";
import { requireAnyModule } from "@/lib/auth";
import { DASHBOARD_TAG } from "@/lib/dashboard/sheets";
import { forgetSavedDashboards } from "@/lib/dashboard/saved";

// A guard so that pressing Refresh over and over cannot hammer Google (this server process only).
const COOLDOWN_MS = 5_000;
let lastRefresh = 0;

/** "Refresh now": forget what was read from the sheets a moment ago, so the next look is straight from Google. */
export async function refreshDashboardAction(): Promise<{ at: string }> {
  await requireAnyModule("dash_buy", "dash_sell");
  const now = Date.now();
  if (now - lastRefresh >= COOLDOWN_MS) {
    lastRefresh = now;
    await forgetSavedDashboards(); // the saved copies go too: the next look is built from the sheets
    updateTag(DASHBOARD_TAG);
    revalidatePath("/dashboard", "layout");
  }
  return { at: new Date().toISOString() };
}
