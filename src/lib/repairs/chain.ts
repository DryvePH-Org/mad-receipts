// The escalation chain for repair approvals: who is asked, when the next person is asked, and what the Telegram message says. Pure code (tested); the sending is in approval-chain.ts.
import { isQuiet } from "@/lib/notify/quiet";

export const REPAIR_TOPIC = "repair_approval";
export const DEFAULT_WAIT_MINUTES = 120;
/** A report is chased at most this many times (the chain can go round a few times; then the group and the Repairs page still show it). */
export const MAX_ASKS = 12;

export interface ChainPerson { userId: string; name: string; position: number; waitMinutes: number; chatId: number | null }

/** Who to ask next: the person after the one asked last (the chain goes round), skipping anyone who has not connected Telegram. Null when nobody can be asked. */
export function pickNext(chain: readonly ChainPerson[], lastUserId: string | null, skipUserIds: readonly string[] = []): ChainPerson | null {
  if (!chain.length) return null;
  const at = lastUserId ? chain.findIndex((p) => p.userId === lastUserId) : -1;
  for (let i = 1; i <= chain.length; i++) {
    const p = chain[(at + i + chain.length) % chain.length];
    if (p.chatId !== null && !skipUserIds.includes(p.userId)) return p;
  }
  return null;
}

/** The time to wait before the next person: the one the last person was given (2 hours when they left the chain). */
export const waitFor = (chain: readonly ChainPerson[], lastUserId: string): number => chain.find((p) => p.userId === lastUserId)?.waitMinutes ?? DEFAULT_WAIT_MINUTES;

/** Minutes from `from` to `to` outside quiet hours (21:00 to 07:00 Manila): an ask sent at 20:50 has used 10 minutes by 07:00 the next day. */
export function wakingMinutes(from: Date, to: Date): number {
  let n = 0;
  for (let t = from.getTime(); t < to.getTime() && n < 100_000; t += 60_000) if (!isQuiet(new Date(t))) n++;
  return n;
}

/** The person's time is up: their wait has passed, counting only the hours outside quiet hours (nobody is expected to answer at night). */
export const isDue = (sentAt: Date, waitMinutes: number, now: Date): boolean => wakingMinutes(sentAt, now) >= waitMinutes;

export interface AskReport { plate: string; vehicle: string | null; problems: string[]; reportedBy: string | null; /** the repairman's answer (null: he did not say) */ canDisplay?: boolean | null }

export function askText(r: AskReport, level: number, waitMinutes: number, who: string): string {
  const head = level === 1 ? `🔧 Repair report: your approval, ${who}` : `⏰ Still waiting: nobody decided yet, so it is your turn, ${who}`;
  const hours = waitMinutes % 60 === 0 ? `${waitMinutes / 60} hour${waitMinutes === 60 ? "" : "s"}` : `${waitMinutes} minutes`;
  return [head, `${r.plate}${r.vehicle ? ` · ${r.vehicle}` : ""}`, ...r.problems.slice(0, 8).map((p) => `• ${p}`), `While repaired: ${r.canDisplay === true ? "can be displayed" : r.canDisplay === false ? "cannot be displayed" : "Unstated (off display until someone says)"}`, r.reportedBy ? `Reported by ${r.reportedBy}` : "", level === 1 ? `If you do not decide in ${hours}, the next person in line is asked.` : ""].filter(Boolean).join("\n");
}

export const askButtons = (askId: string, openUrl: string) => ({
  inline_keyboard: [
    [{ text: "✅ Approve", callback_data: `ra:${askId}:ok` }, { text: "❌ Reject", callback_data: `ra:${askId}:no` }],
    [{ text: "Open in Gold Aces", url: openUrl }],
  ],
});

/** The usual reasons for rejecting a repair, one tap each (the last button asks for it in words). */
export const REJECT_REASONS = ["Too costly", "Not needed now", "Already fixed", "Sell it as is"] as const;
export const rejectReasonButtons = (askId: string) => ({
  inline_keyboard: [
    REJECT_REASONS.slice(0, 2).map((r, i) => ({ text: r, callback_data: `ra:${askId}:r${i}` })),
    REJECT_REASONS.slice(2).map((r, i) => ({ text: r, callback_data: `ra:${askId}:r${i + 2}` })),
    [{ text: "Other (type it)", callback_data: `ra:${askId}:rx` }],
  ],
});

export type AskAction = "ok" | "no" | "reason" | "other";
export function parseAskCallback(data: string | undefined): { askId: string; action: AskAction; reason?: string } | null {
  const m = /^ra:([0-9a-f-]{36}):(ok|okd|no|r[0-3]|rx)$/.exec(data ?? "");
  if (!m) return null;
  if (m[2] === "rx") return { askId: m[1], action: "other" };
  if (m[2].startsWith("r")) return { askId: m[1], action: "reason", reason: REJECT_REASONS[Number(m[2].slice(1))] };
  return { askId: m[1], action: m[2] === "okd" ? "ok" : (m[2] as AskAction) }; // okd: an older ask's "Approve · can display", now a plain approve
}

export const decidedText = (original: string, approve: boolean, by: string, reason: string): string =>
  `${original}\n\n${approve ? `✅ Approved by ${by}` : `❌ Rejected by ${by}${reason ? `: ${reason}` : ""}`}`;
