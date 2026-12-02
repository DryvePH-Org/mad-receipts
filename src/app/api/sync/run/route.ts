import { hasCronSecret } from "@/lib/cron";
import { runOcrQueue } from "@/lib/docs/ocr/queue";
import { dispatch } from "@/lib/grokbot/client";
import { saveDailyCopy } from "@/lib/docsbible/export-server";
import { defaultGrokbotDeps } from "@/lib/grokbot/store";
import { runScheduled } from "@/lib/notify/schedule";
import { processDueJobs } from "@/lib/sync/process";
import { saveFreshDashboards } from "@/lib/dashboard/saved";
import { parseSettings } from "@/lib/deal/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { isQuiet } from "@/lib/notify/quiet";

// Called by the scheduler every 5 minutes with CRON_SECRET.
export async function POST(request: Request) {
  if (!hasCronSecret(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });

  try {
    // each part is tried on its own: one failing never stops the others (the daily copy of the Docs Bible must not wait for receipts)
    const part = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => run().catch((e) => { console.error(`[sync] ${name} failed: ${e instanceof Error ? e.message : "unknown"}`); return null; });
    const summary = await part("receipt jobs", () => processDueJobs());
    // the OR and CR photos waiting to be read (OCR), if an upload's own run did not get to them:
    // started, not waited for: it reads one photo at a time (a minute or more each) and must not hold up the messages and the daily copy below
    void runOcrQueue().catch((e) => console.error(`[sync] ocr queue failed: ${e instanceof Error ? e.message : "unknown"}`));
    const ocr = "started";
    // the grokbot queue: send what has room, give up what the bot never answered (a job added while the server restarted is picked up here)
    const bots = await part("bot queue", () => dispatch(defaultGrokbotDeps()));
    // the Docs Bible is the only copy now: one saved CSV a day (a quick check when today's is already there)
    const backup = await part("daily copy", () => saveDailyCopy());
    // personal Telegram messages: the held ones, the morning digests, the problem alerts
    const notices = await part("notifications", () => runScheduled());
    // the Buy and Sell dashboards read Google Sheets: reading them here keeps their copy fresh in memory, so nobody waits for Google (a deploy empties it)
    const dashboards = isQuiet(new Date()) ? "quiet hours" : await part("dashboard warm-up", async () => {
      // with the goals the pages use, so the very copy a person opens is the warm one
      const { data } = await createAdminClient().from("app_settings").select("config").eq("id", 1).maybeSingle();
      const goals = parseSettings(data?.config).dashboard;
      await saveFreshDashboards(goals); // built from the sheets and saved, so every visit shows it at once
      return "saved";
    });
    return Response.json({ ...(summary ?? { error: "receipt jobs failed" }), ocr, bots, backup, notices, dashboards });
  } catch (err) {
    console.error(`[sync] run failed: ${err instanceof Error ? err.message : "unknown error"}`);
    return Response.json({ error: "Sync run failed" }, { status: 500 });
  }
}
