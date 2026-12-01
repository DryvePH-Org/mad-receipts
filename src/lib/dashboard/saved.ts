import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cacheLife, cacheTag } from "next/cache";
import type { AppSettings } from "@/lib/deal/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { getBuyDashboard, getSellDashboard, type BuyDashboard, type SellDashboard } from "./index";
import { DASHBOARD_TAG } from "./sheets";

// The Buy and Sell dashboards are built from the Google Sheets (a few seconds). The finished dashboard is saved in the database (migration 92), so a
// visit shows the saved one at once: after a deploy, at night, or after a quiet spell, nobody waits for Google. The 5-minute run saves a fresh one
// during the day; "Refresh now" clears them, so the next visit builds from the sheets. Without the migration, the page builds as before.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
type Goals = AppSettings["dashboard"];
const keyOf = (kind: "buy" | "sell", goals: Goals) => `${kind}:${JSON.stringify(goals)}`;
export interface Saved<T> { value: T; builtAt: string; /** minutes since it was built */ ageMinutes: number }

/** The saved copy, kept in this server's memory for 30 seconds (one small read per half minute, not one per visit). */
async function readSaved(key: string): Promise<{ value: unknown; builtAt: string } | null> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 30, expire: 3600 });
  cacheTag(DASHBOARD_TAG);
  const { data, error } = await db().from("dashboard_snapshots").select("data, built_at").eq("key", key).maybeSingle();
  return error || !data ? null : { value: data.data, builtAt: String(data.built_at) };
}

async function save(key: string, value: unknown): Promise<void> {
  await db().from("dashboard_snapshots").upsert({ key, data: value, built_at: new Date().toISOString() }, { onConflict: "key" }).then(() => undefined, () => undefined);
}

async function savedOr<T>(kind: "buy" | "sell", goals: Goals, build: (g: Goals) => Promise<T>): Promise<Saved<T>> {
  const key = keyOf(kind, goals);
  const saved = await readSaved(key).catch(() => null);
  if (saved) return { value: saved.value as T, builtAt: saved.builtAt, ageMinutes: Math.round((Date.now() - Date.parse(saved.builtAt)) / 60_000) };
  const value = await build(goals);
  await save(key, value);
  return { value, builtAt: new Date().toISOString(), ageMinutes: 0 };
}

export const buyDashboard = (goals: Goals) => savedOr<BuyDashboard>("buy", goals, getBuyDashboard);
export const sellDashboard = (goals: Goals) => savedOr<SellDashboard>("sell", goals, getSellDashboard);

/** The 5-minute run: builds both from the sheets (their own cache makes it cheap when nothing changed) and saves them. */
export async function saveFreshDashboards(goals: Goals): Promise<void> {
  const [buy, sell] = await Promise.all([getBuyDashboard(goals), getSellDashboard(goals)]);
  await Promise.all([save(keyOf("buy", goals), buy), save(keyOf("sell", goals), sell)]);
}

/** "Refresh now": the saved copies go, so the next visit builds from the sheets. */
export async function forgetSavedDashboards(): Promise<void> {
  await db().from("dashboard_snapshots").delete().neq("key", "").then(() => undefined, () => undefined);
}
