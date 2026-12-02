import "server-only";
import { switchedOffModules } from "@/lib/features";
import { effectiveModules, type ModuleId } from "@/lib/navigation";
import { roleFromDb, type Role } from "@/lib/roles";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendTo, TelegramError } from "./bot";
import { categoryById } from "./categories";
import { sendAfter } from "./quiet";
import { allLinks, noteLinkError, notifyDb } from "./store";

export const appUrl = (path = ""): string => `${(process.env.APP_URL || process.env.APP_BASE_URL || "https://mad.dryveph.io").replace(/\/$/, "")}${path}`;

export interface NotifyInput {
  category: string;
  text: string;
  /** Only these people (Sales: the owner of the deal). Without it: everyone whose role the category is for. */
  userIds?: readonly string[];
  /** Not this person (they did it themselves). */
  except?: string | null;
  /** A message with the same key (per person) is never sent twice: "money:2026-11-19". */
  dedupe?: string;
  now?: Date;
}
export interface NotifyResult { sent: number; held: number; skipped: number }

const MAX_TRIES = 5;

/**
 * A message about the browser tests' made-up data (receipts "ZZT-E2E…", cars "ZZT…", people "ZZT E2E…"), or any message sent while the test server
 * runs (E2E_SERVER=1): the tests share the live database, and the live server sends what they queue. Only the Super Admin gets these (the owner's
 * rule, 1 Dec 2026): the Admins and the staff are never bothered by a test.
 */
export const isTestMessage = (text: string): boolean => process.env.E2E_SERVER === "1" || /\bZZT[\s-]*E2E\b|\bZZT[\s-]?\d{3,4}\b/i.test(text);

/** Who gets it: connected people of the right role, who have not muted this category. */
async function recipients(category: string, roles: readonly Role[], only?: readonly string[], module?: ModuleId, superOnly = false) {
  const links = await allLinks();
  if (!links.length) return [];
  const ids = links.map((l) => l.userId).filter((id) => !only || only.includes(id));
  if (!ids.length) return [];
  const db = notifyDb();
  const [{ data: profiles }, { data: muted }] = await Promise.all([
    db.from("profiles").select("id, role, module_grants, module_denies").in("id", ids),
    db.from("notify_prefs").select("user_id").eq("category", category).eq("enabled", false).in("user_id", ids),
  ]);
  const off = new Set((muted ?? []).map((m) => String(m.user_id)));
  const roleOf = new Map((profiles ?? []).map((p) => [String(p.id), roleFromDb(p.role)]));
  const has = new Set((profiles ?? []).filter((p) => module && !switchedOffModules().includes(module) && effectiveModules(roleFromDb(p.role), Array.isArray(p.module_grants) ? p.module_grants : [], Array.isArray(p.module_denies) ? p.module_denies : []).includes(module)).map((p) => String(p.id)));
  if (superOnly) return links.filter((l) => ids.includes(l.userId) && roleOf.get(l.userId) === "super_admin");
  return links.filter((l) => ids.includes(l.userId) && !off.has(l.userId) && (roles.includes(roleOf.get(l.userId) as Role) || has.has(l.userId)));
}

async function deliver(row: { id: string; user_id: string; body: string; attempts: number }, chatId: number): Promise<boolean> {
  const db = notifyDb();
  try {
    await sendTo(chatId, row.body);
    await db.from("notify_outbox").update({ sent_at: new Date().toISOString(), attempts: row.attempts + 1, error: null }).eq("id", row.id);
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : "unknown";
    const gone = e instanceof TelegramError && e.gone;
    await db.from("notify_outbox").update({ attempts: gone ? MAX_TRIES : row.attempts + 1, error: message.slice(0, 300) }).eq("id", row.id);
    if (gone) await noteLinkError(row.user_id, "The chat is closed or the bot was blocked. Connect Telegram again.");
    return false;
  }
}

/** Sends one message to the people it is for: now, or at 07:00 when it is quiet hours (urgent ones never wait). */
export async function notify(input: NotifyInput): Promise<NotifyResult> {
  const cat = categoryById(input.category);
  if (!cat) throw new Error(`Unknown notification category: ${input.category}`);
  const now = input.now ?? new Date();
  const people = (await recipients(cat.id, cat.roles, input.userIds, cat.module, isTestMessage(input.text))).filter((p) => p.userId !== input.except);
  const out: NotifyResult = { sent: 0, held: 0, skipped: 0 };
  const db = notifyDb();
  for (const p of people) {
    const when = cat.urgent ? now : sendAfter(now);
    const { data: row, error } = await db.from("notify_outbox").insert({ user_id: p.userId, category: cat.id, body: input.text.slice(0, 4096), dedupe_key: input.dedupe ?? null, send_after: when.toISOString() }).select("id, user_id, body, attempts").single();
    if (error || !row) { out.skipped++; continue; } // already sent (same dedupe key) or could not be saved
    if (when.getTime() > now.getTime()) { out.held++; continue; }
    if (await deliver(row as { id: string; user_id: string; body: string; attempts: number }, p.chatId)) out.sent++; else out.skipped++;
  }
  return out;
}

/** The same, but a failure is only logged: a message that cannot be sent must never stop the work that caused it. */
export async function tell(input: NotifyInput): Promise<void> {
  try { await notify(input); } catch (e) { console.warn(`[notify] ${input.category} not sent: ${e instanceof Error ? e.message : "unknown"}`); }
}

/** Sends what was held for quiet hours and retries what failed (called every 5 minutes). */
export async function flushOutbox(now = new Date()): Promise<{ sent: number; failed: number }> {
  const db = notifyDb();
  const { data: due } = await db.from("notify_outbox").select("id, user_id, body, attempts").is("sent_at", null).lt("attempts", MAX_TRIES).lte("send_after", now.toISOString()).order("send_after").limit(60);
  if (!due?.length) return { sent: 0, failed: 0 };
  const chat = new Map((await allLinks()).map((l) => [l.userId, l.chatId]));
  // a test message queued for someone other than the Super Admin (by an older test server) is held, never sent
  const testFor = [...new Set((due as { user_id: string; body: string }[]).filter((r) => isTestMessage(r.body)).map((r) => r.user_id))];
  const { data: supers } = testFor.length ? await db.from("profiles").select("id").in("id", testFor).eq("role", "super_admin") : { data: [] as { id: string }[] };
  const superIds = new Set((supers ?? []).map((p) => String(p.id)));
  let sent = 0, failed = 0;
  for (const r of due as { id: string; user_id: string; body: string; attempts: number }[]) {
    if (isTestMessage(r.body) && !superIds.has(r.user_id)) { await db.from("notify_outbox").update({ attempts: MAX_TRIES, error: "A browser-test message: only the Super Admin gets these." }).eq("id", r.id); continue; }
    const chatId = chat.get(r.user_id);
    if (!chatId) { await db.from("notify_outbox").update({ attempts: MAX_TRIES, error: "Not connected." }).eq("id", r.id); failed++; continue; }
    if (await deliver(r, chatId)) sent++; else failed++;
  }
  return { sent, failed };
}

/** The profile name of a user, for messages ("Maria added a car"). */
export async function nameOf(userId: string | null | undefined): Promise<string> {
  if (!userId) return "Someone";
  const { data } = await createAdminClient().from("profiles").select("full_name").eq("id", userId).maybeSingle();
  return data?.full_name?.trim() || "Someone";
}
