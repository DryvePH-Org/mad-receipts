import "server-only";
import { pesos } from "@/lib/deals";
import { dealStatusKey } from "@/lib/deal/status";
import { manilaToday } from "@/lib/dates";
import { createAdminClient } from "@/lib/supabase/admin";
import { pricingNoticeText, type PricingCar } from "@/lib/cars/pricing-notice";
import { docsDb } from "@/lib/docsbible/review-server";
import { createTelegramClient } from "@/lib/telegram";
import { appUrl, isTestMessage, nameOf, tell } from "./index";

// The messages that go out the moment something happens. Each one only reads what it needs and never throws.

interface DealLine { id: string; dealNo: string; buyer: string; units: string; owner: string; settled: boolean; released: boolean }

async function dealLine(dealId: string): Promise<DealLine | null> {
  const { data } = await createAdminClient().from("deal_summaries").select("id, deal_no, buyer_name, units, created_by, balance, due_date, sale_type, loan_status, status").eq("id", dealId).maybeSingle();
  if (!data) return null;
  const units = (Array.isArray(data.units) ? (data.units as { plate?: string; make_type?: string }[]).map((u) => u.make_type || u.plate || "") : []).filter(Boolean).join(", ");
  const key = dealStatusKey({ status: data.status, balance: Math.round(Number(data.balance) * 100), due_date: data.due_date, sale_type: data.sale_type, loan_status: data.loan_status }, manilaToday());
  return { id: data.id, dealNo: data.deal_no, buyer: data.buyer_name, units, owner: data.created_by, settled: key === "settled", released: data.loan_status === "released" };
}

/** A receipt was saved: when it settles the deal, the deal's owner is told. */
export async function receiptSaved(receiptId: string): Promise<void> {
  try {
    const { data: r } = await createAdminClient().from("receipts").select("deal_id").eq("id", receiptId).maybeSingle();
    if (!r) return;
    const deal = await dealLine(r.deal_id);
    if (deal?.settled) await tell({ category: "deal_settled", userIds: [deal.owner], dedupe: `settled:${deal.id}`, text: `💰 Deal settled\n${deal.dealNo} · ${deal.buyer}${deal.units ? ` · ${deal.units}` : ""}\nThe balance is fully paid.\n${appUrl(`/deals/${deal.id}`)}` });
  } catch (e) { console.warn(`[notify] receipt saved: ${e instanceof Error ? e.message : "unknown"}`); }
}

/** An Admin deleted a transaction: the Admins hear who did it and what went. */
export async function transactionDeleted(actorId: string, what: { dealNo: string; buyer: string; receipts: number }): Promise<void> {
  try {
    const who = await nameOf(actorId);
    await tell({ category: "void_cancel", except: actorId, text: `🗑 Transaction deleted\n${what.dealNo} · ${what.buyer} · ${what.receipts} ${what.receipts === 1 ? "receipt" : "receipts"}\nBy ${who}.` });
  } catch (e) { console.warn(`[notify] transaction deleted: ${e instanceof Error ? e.message : "unknown"}`); }
}

/** The loan was marked released: the deal's owner is told (and when that settles the deal, it says so). */
export async function loanReleased(dealId: string): Promise<void> {
  try {
    const deal = await dealLine(dealId);
    if (!deal) return;
    await tell({ category: "deal_settled", userIds: [deal.owner], dedupe: `released:${deal.id}`, text: `🏦 Loan released\n${deal.dealNo} · ${deal.buyer}${deal.units ? ` · ${deal.units}` : ""}${deal.settled ? "\nThe deal is settled." : ""}\n${appUrl(`/deals/${deal.id}`)}` });
  } catch (e) { console.warn(`[notify] loan released: ${e instanceof Error ? e.message : "unknown"}`); }
}

/** A receipt was voided or a deal cancelled: the Admins hear who did it. */
export async function voidedOrCancelled(kind: "void" | "cancel", actorId: string, what: { receiptId?: string; dealId?: string; reason: string }): Promise<void> {
  try {
    const admin = createAdminClient();
    const who = await nameOf(actorId);
    let line = "";
    if (what.receiptId) {
      const { data: r } = await admin.from("receipts").select("receipt_no, amount, deal_id").eq("id", what.receiptId).maybeSingle();
      const deal = r ? await dealLine(r.deal_id) : null;
      line = r ? `Receipt ${r.receipt_no} · ${pesos(r.amount)}${deal ? ` · ${deal.buyer}` : ""}` : "A receipt";
    } else if (what.dealId) {
      const deal = await dealLine(what.dealId);
      line = deal ? `Deal ${deal.dealNo} · ${deal.buyer}${deal.units ? ` · ${deal.units}` : ""}` : "A deal";
    }
    await tell({ category: "void_cancel", except: actorId, text: `${kind === "void" ? "🗑️ Receipt voided" : "🚫 Deal cancelled"} by ${who}\n${line}\nReason: ${what.reason || "none given"}` });
  } catch (e) { console.warn(`[notify] void/cancel: ${e instanceof Error ? e.message : "unknown"}`); }
}

export const userChanged = (actorId: string, text: string) => nameOf(actorId).then((who) => tell({ category: "user_change", except: actorId, text: `👤 ${text}\nBy ${who}.` }));

/** A new car was added in MAD: Documentation hears it, unless they added it themselves, and the pricing group is told it waits for a price. */
export const carAdded = async (plate: string, name: string, actorId: string) => {
  const who = await nameOf(actorId);
  await Promise.allSettled([
    tell({ category: "car_added", except: actorId, text: `🚗 New car added by ${who}\n${name} (${plate})\n${appUrl(`/documents/${plate}`)}` }),
    newCarForPricing(plate),
  ]);
};

/**
 * The pricing group (TELEGRAM_PRICING_CHAT_ID, sent by the MAD bot TELEGRAM_BOT_TOKEN) hears that a new car waits in "New cars to price", with its
 * short details. Not set: nothing is sent. A browser test's made-up car is not posted. Never throws.
 */
export async function newCarForPricing(plate: string): Promise<void> {
  const chat = process.env.TELEGRAM_PRICING_CHAT_ID;
  if (!chat) return;
  try {
    const { data } = await docsDb().from("docs_units").select("plate_no, plate_display, year_model, make, model_variant, color, trans, fuel, mileage")
      .eq("plate_no", plate).eq("in_stock", true).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (!data) return;
    const text = pricingNoticeText(data as PricingCar);
    if (isTestMessage(text)) return;
    await createTelegramClient(chat).sendMessage(text);
  } catch (e) { console.warn(`[notify] pricing group: ${e instanceof Error ? e.message : "unknown"}`); }
}

/** Sales put sold papers on a car: Documentation hears it once an hour per car, not once per photo. */
export const soldPapersAdded = async (plate: string, name: string, actorId: string) => tell({ category: "sold_papers_added", except: actorId, dedupe: `sold-added:${plate}:${new Date().toISOString().slice(0, 13)}`, text: `📷 Sold papers added by ${await nameOf(actorId)}\n${name} (${plate})\n${appUrl(`/documents/${plate}`)}` });

/** A photo upload failed because Drive (the Apps Script) did not work, not because of what the person typed: the Admins hear it, at most once an hour. */
export async function driveProblem(message: string): Promise<void> {
  if (!/Apps Script|Could not reach|did not answer|Script error|DOC_|script is still|Drive/i.test(message)) return;
  await tell({ category: "system_alert", dedupe: `alert:drive:${new Date().toISOString().slice(0, 13)}`, text: `🚨 A document upload to Google Drive failed.\n${message.slice(0, 300)}\nCheck the Apps Script deployment and Admin → Go-live check.\n${appUrl("/admin/golive")}` });
}

