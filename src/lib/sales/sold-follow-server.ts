import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { manilaToday } from "@/lib/dates";
import { carStateFor, isRecentSale } from "@/lib/payments/sales-plan";
import { allRows } from "@/lib/supabase/select-all";
import { createAdminClient } from "@/lib/supabase/admin";
import { cancelledInMad, followSold, releaseDayOf, sameBuyerLoose, typoSameBuyer, type SoldFollow } from "./sold-follow";

// The Sold tabs of the Sell sheet (MAD Consolidated), as copied into sheet_sold_rows, move each car the way the AR bot in Telegram moved the sheet:
// Car Inventory's status (Reserved, then Sold) and the car's sale record (made when MAD has none, its payment status kept true). Like the passbook
// import (payments/sales-import.ts): only recent sales (45 days), never a car that is not for sale, for repair or shipped, and never back.

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

/** `sale`: what happened to the car's sale record. "check": MAD has another buyer the sheet never names; nothing is changed, a person decides. */
export interface SoldFollowChange { plate: string; from: string | null; to: string | null; sale: "made" | "updated" | "cancelled and made" | "cancelled" | "check" | null; why: string }

type Row = { tab: string; row_no: number; plate_no: string; status: string; salesman: string[] | null; buyer: string | null; agreed_price: number | null; reservation_date: string | null; release_date: string | null; financing_firm: string | null };
type Unit = { id: string; plate_no: string; stock_state: string | null; year_model: string | null; make: string | null; model_variant: string | null; color: string | null };
type Sale = { id: string; plate_no: string; buyer: string | null; sales: string | null; agreed_price: number | null; payment_status: string | null; stage: string; sold_on: string | null; handed_off_at: string | null };
type Cancelled = { plate_no: string; buyer: string | null; source_key: string | null };

export async function followSoldTabs(opts: { apply: boolean }): Promise<SoldFollowChange[]> {
  const client = db(), today = manilaToday();
  const [{ data: rows }, { data: units }, { data: sales }, { data: cancelled }] = await Promise.all([
    allRows<Row>((from, to) => client.from("sheet_sold_rows").select("tab, row_no, plate_no, status, salesman, buyer, agreed_price, reservation_date, release_date, financing_firm").neq("plate_no", "").order("tab").order("row_no").range(from, to)),
    allRows<Unit>((from, to) => client.from("docs_units_current").select("id, plate_no, stock_state, year_model, make, model_variant, color").order("id").range(from, to)),
    allRows<Sale>((from, to) => client.from("car_sales").select("id, plate_no, buyer, sales, agreed_price, payment_status, stage, sold_on, handed_off_at").eq("is_reference", false).neq("stage", "cancelled").order("id").range(from, to)),
    allRows<Cancelled>((from, to) => client.from("car_sales").select("plate_no, buyer, source_key").eq("is_reference", false).eq("stage", "cancelled").order("id").range(from, to)),
  ]);
  const unitOf = new Map((units ?? []).map((u) => [u.plate_no, u]));
  const salesOf = new Map<string, Sale[]>(), cancelledOf = new Map<string, Cancelled[]>();
  for (const s of sales ?? []) salesOf.set(s.plate_no, [...(salesOf.get(s.plate_no) ?? []), s]);
  for (const s of cancelled ?? []) cancelledOf.set(s.plate_no, [...(cancelledOf.get(s.plate_no) ?? []), s]);
  const plan = followSold((rows ?? []).map((r) => ({ tab: r.tab, row: r.row_no, plate: r.plate_no, status: r.status ?? "", salesman: r.salesman ?? [], buyer: r.buyer ?? "", agreedPrice: r.agreed_price === null ? null : Number(r.agreed_price), reservationDate: r.reservation_date, releaseDate: r.release_date, financing: r.financing_firm ?? "" })));

  const out: SoldFollowChange[] = [];
  for (const f of plan) {
    const mine = salesOf.get(f.plate) ?? [];
    // the latest row is a cancelled sale: MAD's record of that buyer's sale is cancelled too (papers never handed off), whatever its age
    if (!f.want) {
      const dead = f.buyer ? mine.filter((s) => s.stage === "in_process" && !s.handed_off_at && sameBuyerLoose(s.buyer, f.buyer)) : [];
      if (dead.length) {
        if (opts.apply) for (const d of dead) await client.from("car_sales").update({ stage: "cancelled", note: `Cancelled: the Sell sheet marks this sale CANCELLED (${f.tab} row ${f.row}).`, updated_at: new Date().toISOString() }).eq("id", d.id);
        out.push({ plate: f.plate, from: null, to: null, sale: "cancelled", why: `${f.tab} row ${f.row}: cancelled` });
      }
      continue;
    }
    // the car's status in Car Inventory follows only a recent sale (a car sold last spring may be on the lot again); its sale record's payment status follows any
    const recent = isRecentSale(f.day, today);
    const unit = unitOf.get(f.plate);
    const from = unit?.stock_state ?? null;
    const to = recent && unit ? carStateFor(from, f.payStatus!) : null;
    const sale = recent ? await saleChange(client, f, mine, cancelledOf.get(f.plate) ?? [], unit ?? null, opts.apply) : await paidOnly(client, f, mine, opts.apply);
    if (!to && !sale) continue;
    out.push({ plate: f.plate, from, to, sale, why: `${f.tab} row ${f.row}: ${f.want === "Sold" ? "fully paid" : "reserved"} to ${f.buyer || "no buyer written"}` });
    if (opts.apply && unit && to) {
      // only from the state it was read in: a person who changed it a moment ago wins
      const q = client.from("docs_units").update({ stock_state: to, state_for: f.agent, state_on: f.day, last_change_source: "sheet" }).eq("id", unit.id);
      await (from === null ? q.is("stock_state", null) : q.eq("stock_state", from));
    }
  }
  return out;
}

/** An older sale: only its payment status follows the sheet (no record is made or cancelled from an old row). */
async function paidOnly(client: SupabaseClient, f: SoldFollow, mine: Sale[], apply: boolean): Promise<SoldFollowChange["sale"]> {
  const known = mine.find((s) => sameBuyerLoose(s.buyer, f.buyer) || typoSameBuyer(s.buyer, f.buyer));
  if (!known || !f.payStatus || known.payment_status === f.payStatus || (known.payment_status === "loan_released" && f.payStatus === "paid") || (known.payment_status === "paid" && f.payStatus === "partial")) return null;
  if (apply) await client.from("car_sales").update({ payment_status: f.payStatus, payment_status_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", known.id);
  return "updated";
}

/** The car's sale record follows the sheet: made when MAD has none for this buyer, its payment status and the empty facts filled when it has one. */
async function saleChange(client: SupabaseClient, f: SoldFollow, mine: Sale[], cancelled: Cancelled[], unit: Unit | null, apply: boolean): Promise<SoldFollowChange["sale"]> {
  // the same buyer with a typo: the sheet's spelling wins, and any open Data check item about it is settled
  const typo = mine.find((s) => s.buyer && !sameBuyerLoose(s.buyer, f.buyer) && typoSameBuyer(s.buyer, f.buyer));
  if (typo) {
    if (apply) {
      await client.from("car_sales").update({ buyer: f.buyer, updated_at: new Date().toISOString() }).eq("id", typo.id);
      await client.from("docs_review_items").update({ status: "resolved", decision: `The Sell sheet's spelling was kept: ${f.buyer}`, resolved_at: new Date().toISOString() }).eq("plate_no", f.plate).eq("kind", "other").eq("status", "open").like("message", "The Sell sheet%");
    }
    return "updated";
  }
  const known = mine.find((s) => sameBuyerLoose(s.buyer, f.buyer)) ?? mine.find((s) => !s.buyer);
  if (!known) {
    if (!f.buyer) return null;
    // MAD already cancelled this sale: the Sold tab never makes it again (it was tried every few minutes, stopped only by the record's key); a person decides
    if (cancelledInMad(f, cancelled)) {
      if (apply) await openCheck(client, f.plate, unit, `The Sell sheet (${f.tab} row ${f.row}) says ${f.plate} was sold to ${f.buyer}, but MAD has this sale cancelled (the passbook marks it as not happening). Check the two sheets; if the sale is on, reopen it on the car's Sale and transfer tab.`);
      return "check";
    }
    // a record for a buyer whose sale the sheet cancelled: that sale did not happen (only while its papers were never handed off)
    const dead = mine.filter((s) => s.buyer && f.cancelledBuyers.some((b) => sameBuyerLoose(s.buyer, b)) && !s.handed_off_at && s.stage === "in_process");
    const others = mine.filter((s) => !dead.includes(s));
    // another buyer the sheet never names, sold around the same time: maybe the same sale under another name; a person decides
    const near = others.some((s) => !s.sold_on || !f.soldOn || Math.abs(Date.parse(s.sold_on) - Date.parse(f.soldOn)) <= 60 * 86_400_000);
    if (near) {
      // one open item in the data check, not a new one every 5 minutes
      if (apply) await openCheck(client, f.plate, unit, `The Sell sheet (${f.tab} row ${f.row}) says ${f.plate} was sold to ${f.buyer}; MAD's sale record says ${others.map((s) => s.buyer ?? "no buyer").join(", ")}. The same buyer spelled differently, or another sale? Correct the buyer on the car's Sale and transfer tab.`);
      return "check";
    }
    if (apply) {
      for (const d of dead) await client.from("car_sales").update({ stage: "cancelled", note: `Cancelled: the Sell sheet marks this buyer's sale CANCELLED and the car was sold to ${f.buyer} (${f.tab} row ${f.row}).`, updated_at: new Date().toISOString() }).eq("id", d.id);
      const car = unit ? [unit.year_model, unit.make, unit.model_variant, unit.color].filter(Boolean).join(" ") : null;
      await client.from("car_sales").insert({ plate_no: f.plate, unit_id: unit?.id ?? null, car_text: car, route: "unknown", stage: "in_process", source: "sheet", source_key: `sold|${f.tab}|${f.row}`,
        buyer: f.buyer, sales: f.agent, agreed_price: f.agreedPrice, sold_on: f.soldOn, financing: f.financing, payment_status: f.payStatus, payment_status_at: new Date().toISOString() });
    }
    return dead.length ? "cancelled and made" : "made";
  }
  const patch: Record<string, unknown> = {};
  if (f.payStatus && known.payment_status !== f.payStatus && !(known.payment_status === "loan_released" && f.payStatus === "paid") && !(known.payment_status === "paid" && f.payStatus === "partial")) { patch.payment_status = f.payStatus; patch.payment_status_at = new Date().toISOString(); }
  // the Sold tab's agent wins (the AR bot writes it): an agent MAD kept from an earlier sale or import is replaced, not only an empty one (NDZ7659: SWEET → ELLA)
  if (f.agent && (known.sales ?? "").trim().toUpperCase() !== f.agent) patch.sales = f.agent;
  if ((known.agreed_price === null || known.agreed_price === undefined) && f.agreedPrice !== null) patch.agreed_price = f.agreedPrice;
  if (!known.buyer && f.buyer) patch.buyer = f.buyer;
  if (!Object.keys(patch).length) return null;
  if (apply) await client.from("car_sales").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", known.id);
  return "updated";
}

/** One open item in the Data check, not a new one every 5 minutes. */
async function openCheck(client: SupabaseClient, plate: string, unit: Unit | null, message: string): Promise<void> {
  const { data: open } = await client.from("docs_review_items").select("id").eq("plate_no", plate).eq("kind", "other").eq("status", "open").eq("message", message).limit(1);
  if (!open?.length) await client.from("docs_review_items").insert({ plate_no: plate, unit_id: unit?.id ?? null, kind: "other", message });
}

/** The date sold the SOLD INFORMATION sheet uses for this sale: the day the car was released to this buyer (the Sold tabs), else MAD's sale date. */
export async function dateSoldForSheet(plate: string, buyer: string | null, soldOn: string | null): Promise<string | null> {
  if (!buyer?.trim()) return soldOn;
  const { data } = await db().from("sheet_sold_rows").select("tab, row_no, plate_no, buyer, release_date").eq("plate_no", plate);
  const rows = (data ?? []).map((r) => ({ tab: String(r.tab), row: Number(r.row_no), plate: String(r.plate_no), buyer: String(r.buyer ?? ""), releaseDate: (r.release_date as string | null) ?? null }));
  return releaseDayOf(rows, plate, buyer) ?? soldOn;
}
