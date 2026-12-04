import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { selectAll } from "@/lib/supabase/select-all";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SalePayment } from "./parse";
import { manilaToday } from "@/lib/dates";
import { carStateFor, chainSales, rowOrder, isRecentSale, planSales, planSheetSale, type ExistingSale, type SalePlan, type SheetSalePlan, type SheetSaleRow, type SoldFact } from "./sales-plan";
import { otherBuyer, sameBuyerLoose, tabOrder, typoSameBuyer } from "@/lib/sales/sold-follow";

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export interface SalesImport { plans: (SalePlan | SheetSalePlan)[]; created: number; cancelled?: number; updated: number; skipped: { plate: string; reason: string }[]; payments: number; carStates: { plate: string; from: string | null; to: string }[] }

/**
 * Makes the sale records of one SALES MONITORING tab (already copied into sheet_sale_payments) and their payments. The sheet is the source of truth:
 * the buyer, price, date, financing company and payment status follow it; the transfer fields of a record are never touched. With dryRun nothing is written.
 */
export async function importSheetSales(tab: string, dryRun = false): Promise<SalesImport> {
  const client = db();
  if (!(await client.from("sheet_sale_rows").select("row_no").limit(1)).error) return importSheetSalesWhole(tab, dryRun);
  const rows = await selectAll<Record<string, unknown>>((from, to) => client.from("sheet_sale_payments").select("tab, row_no, stage, buyer, plate_no, sale_type, agreed_price, bank, pay_date, amount, ar_no").eq("tab", tab).order("row_no").range(from, to) as unknown as PromiseLike<{ data: never[] | null; error: { message: string } | null }>);
  const pays: SalePayment[] = rows.map((r) => ({ tab: String(r.tab), row: Number(r.row_no), stage: r.stage as SalePayment["stage"], buyer: String(r.buyer ?? ""), plate: String(r.plate_no ?? ""), saleType: String(r.sale_type ?? ""), agreedPrice: r.agreed_price === null ? null : Number(r.agreed_price), bank: String(r.bank ?? ""), date: (r.pay_date as string | null) ?? null, amount: Number(r.amount), arNo: String(r.ar_no ?? ""), raw: {}, problems: [] }));
  const plates = [...new Set(pays.map((p) => p.plate).filter(Boolean))];
  const existing: ExistingSale[] = [];
  for (const part of chunk(plates, 100)) {
    const { data } = await client.from("car_sales").select("id, plate_no, buyer, source_key, stage").in("plate_no", part);
    for (const r of data ?? []) existing.push({ id: r.id as string, plate: r.plate_no as string, buyer: (r.buyer as string | null) ?? null, sourceKey: (r.source_key as string | null) ?? null, stage: (r.stage as string | null) ?? null });
  }
  const plans = planSales(pays, existing);
  const out: SalesImport = { plans, created: 0, updated: 0, skipped: [], payments: 0, carStates: [] };
  const today = manilaToday();
  for (const p of plans) {
    if (p.action === "skip") { out.skipped.push({ plate: p.plate, reason: p.reason ?? "" }); continue; }
    const { data: unit } = await client.from("docs_units").select("id, year_model, make, model_variant, color, stock_state").eq("plate_no", p.plate).is("archived_at", null).order("arrival_date", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
    // the car's status follows a recent sale on the sheet (paid in full: Sold; money in, balance left: Reserved)
    const lastPaid = p.payments.map((x) => x.date).filter((d): d is string => !!d).sort().pop() ?? p.soldOn;
    const to = unit && isRecentSale(lastPaid, today) ? carStateFor((unit.stock_state as string | null) ?? null, p.status) : null;
    if (unit && to) out.carStates.push({ plate: p.plate, from: (unit.stock_state as string | null) ?? null, to });
    if (dryRun) { if (p.action === "create") out.created++; else out.updated++; out.payments += p.payments.length; continue; }
    if (unit && to) await client.from("docs_units").update({ stock_state: to, last_change_source: "sheet" }).eq("id", unit.id as string).eq("stock_state", (unit.stock_state as string | null) ?? "");
    // what the sheet says follows it; what the sheet leaves empty is not erased in MAD
    const facts: Record<string, unknown> = { buyer: p.buyer, payment_status: p.status, payment_status_at: new Date().toISOString() };
    if (p.agreedPrice !== null) facts.agreed_price = p.agreedPrice;
    if (p.soldOn) facts.sold_on = p.soldOn;
    if (p.financing) facts.financing = p.financing;
    let saleId = p.saleId;
    if (p.action === "create") {
      const car = unit ? [unit.year_model, unit.make, unit.model_variant, unit.color].filter(Boolean).join(" ") : null;
      const { data, error } = await client.from("car_sales").insert({ plate_no: p.plate, unit_id: unit?.id ?? null, car_text: car, route: "unknown", stage: "in_process", source: "sheet", source_key: p.sourceKey, ...facts }).select("id").single();
      if (error || !data) throw new Error(`The sale of ${p.plate} could not be made: ${error?.message}`);
      saleId = data.id as string; out.created++;
    } else {
      // a record a deal made now belongs to the sheet, so removing the deal later does not remove the sale
      const { data: was } = await client.from("car_sales").select("source_key, buyer").eq("id", saleId!).maybeSingle();
      const key = (was?.source_key as string | null) ?? null;
      // another person takes the record over (the car sold again): the earlier buyer's address, contact and agent go (the Sold tab gives the agent again)
      const newBuyer = otherBuyer(was?.buyer as string | null, p.buyer) ? { address: null, contact: null, sales: null } : {};
      const detach = !key || key.startsWith("deal|") ? { source: "sheet", source_key: p.sourceKey, deal_id: null } : {};
      const { error } = await client.from("car_sales").update({ ...facts, ...detach, ...newBuyer }).eq("id", saleId!);
      if (error) throw new Error(`The sale of ${p.plate} could not be updated: ${error.message}`);
      out.updated++;
    }
    await client.from("car_sale_payments").delete().eq("sale_id", saleId!);
    const { error } = await client.from("car_sale_payments").insert(p.payments.map((x) => ({ sale_id: saleId, plate_no: x.plate, stage: x.stage, bank: x.bank || null, paid_on: x.date, amount: x.amount, ar_no: x.arNo || null, source_tab: x.tab, source_row: x.row })));
    if (error) throw new Error(`The payments of ${p.plate} could not be saved: ${error.message}`);
    out.payments += p.payments.length;
  }
  return out;
}

type Q = PromiseLike<{ data: never[] | null; error: { message: string } | null }>;
const toPay = (r: Record<string, unknown>): SalePayment => ({ tab: String(r.tab), row: Number(r.row_no), stage: r.stage as SalePayment["stage"], buyer: String(r.buyer ?? ""), plate: String(r.plate_no ?? ""), saleType: String(r.sale_type ?? ""), agreedPrice: r.agreed_price === null ? null : Number(r.agreed_price), bank: String(r.bank ?? ""), date: (r.pay_date as string | null) ?? null, amount: Number(r.amount), arNo: String(r.ar_no ?? ""), raw: {}, problems: [] });
const toRow = (r: Record<string, unknown>): SheetSaleRow => ({
  tab: String(r.tab), row: Number(r.row_no), plate: String(r.plate_no ?? ""), buyer: String(r.buyer ?? ""), saleType: String(r.sale_type ?? ""), approval: String(r.approval ?? ""),
  agreedPrice: r.agreed_price === null ? null : Number(r.agreed_price), sheetBalance: r.sheet_balance === null ? null : Number(r.sheet_balance), state: r.state as SheetSaleRow["state"], remarks: String(r.remarks ?? ""),
  tradeIn: r.trade_in_value !== null || r.trade_in_car ? { value: r.trade_in_value === null ? null : Number(r.trade_in_value), car: String(r.trade_in_car ?? ""), date: (r.trade_in_date as string | null) ?? null } : null,
});

/**
 * Migration 94 on: the sales of the cars of one tab, each from its latest row in any month (a yellow row goes on in a later tab, which writes its earlier
 * payments again), so importing an older month never undoes a newer one. A red or cancelled row cancels MAD's record of that buyer's sale while its papers have not moved.
 */
async function importSheetSalesWhole(tab: string, dryRun: boolean): Promise<SalesImport> {
  const client = db();
  const here = await selectAll<Record<string, unknown>>((from, to) => client.from("sheet_sale_rows").select("plate_no").eq("tab", tab).order("row_no").range(from, to) as unknown as Q);
  const plates = [...new Set(here.map((r) => String(r.plate_no)).filter(Boolean))];
  const rows: SheetSaleRow[] = [], pays: SalePayment[] = [], existing: ExistingSale[] = [], soldRows: { tab: string; row: number; plate: string; buyer: string; status: string; firm: string }[] = [];
  /** the Sell sheet's latest Sold-tab row of the same car and buyer */
  const soldOf = (plate: string, buyer: string): SoldFact | null => {
    const same = soldRows.filter((x) => x.plate === plate && buyer && x.buyer && (sameBuyerLoose(x.buyer, buyer) || typoSameBuyer(x.buyer, buyer))).sort((a, b) => tabOrder(b.tab) - tabOrder(a.tab) || b.row - a.row);
    return same[0] ? { status: same[0].status, firm: same[0].firm } : null;
  };
  for (const part of chunk(plates, 100)) {
    const [r, p, { data: e }] = await Promise.all([
      selectAll<Record<string, unknown>>((from, to) => client.from("sheet_sale_rows").select("tab, row_no, plate_no, buyer, sale_type, approval, agreed_price, trade_in_value, trade_in_car, trade_in_date, sheet_balance, state, remarks").in("plate_no", part).order("tab").order("row_no").range(from, to) as unknown as Q),
      selectAll<Record<string, unknown>>((from, to) => client.from("sheet_sale_payments").select("tab, row_no, stage, buyer, plate_no, sale_type, agreed_price, bank, pay_date, amount, ar_no").in("plate_no", part).order("tab").order("row_no").order("stage").range(from, to) as unknown as Q),
      client.from("car_sales").select("id, plate_no, buyer, source_key, stage, handed_off_at").in("plate_no", part),
    ]);
    const { data: s } = await client.from("sheet_sold_rows").select("tab, row_no, plate_no, buyer, status, financing_firm").in("plate_no", part);
    soldRows.push(...(s ?? []).map((x) => ({ tab: String(x.tab), row: Number(x.row_no), plate: String(x.plate_no), buyer: String(x.buyer ?? ""), status: String(x.status ?? ""), firm: String(x.financing_firm ?? "") })));
    rows.push(...r.map(toRow)); pays.push(...p.map(toPay));
    for (const x of e ?? []) existing.push({ id: x.id as string, plate: x.plate_no as string, buyer: (x.buyer as string | null) ?? null, sourceKey: (x.source_key as string | null) ?? null, stage: (x.stage as string | null) ?? null, handedOff: !!x.handed_off_at });
  }
  // the newest sale of each car picks its record first
  const sales = chainSales(rows).sort((a, b) => rowOrder(b.latest) - rowOrder(a.latest));
  const newestOf = new Map<string, string>();
  for (const s of sales) if (!newestOf.has(s.latest.plate)) newestOf.set(s.latest.plate, `${s.latest.tab}#${s.latest.row}`);
  const claimed = new Set<string>();
  const out: SalesImport = { plans: [], created: 0, updated: 0, cancelled: 0, skipped: [], payments: 0, carStates: [] };
  const today = manilaToday();
  const errors: string[] = [];
  for (const sale of sales) {
    try { await importOne(sale); } catch (e) { errors.push(e instanceof Error ? e.message : `the sale of ${sale.latest.plate} could not be saved`); }
  }
  // the others are saved; the ones that failed are named (the copy shows them, and the next copy tries again)
  if (errors.length) throw new Error(`${errors.length} of ${sales.length} sales could not be saved: ${errors.slice(0, 3).join("; ")}`);
  return out;

  async function importOne(sale: (typeof sales)[number]): Promise<void> {
    const mine = pays.filter((p) => p.tab === sale.latest.tab && p.row === sale.latest.row);
    const p = planSheetSale(sale, mine, existing, claimed, newestOf.get(sale.latest.plate) === `${sale.latest.tab}#${sale.latest.row}`, soldOf(sale.latest.plate, sale.latest.buyer));
    out.plans.push(p);
    if (p.saleId) claimed.add(p.saleId);
    if (p.action === "skip") { out.skipped.push({ plate: p.plate, reason: p.reason ?? "" }); return; }
    if (p.action === "cancel") {
      if (!dryRun) await client.from("car_sales").update({ stage: "cancelled", note: `Cancelled: the passbook marks this sale as not happening (${p.sheetRow}).`, passbook_row: p.sheetRow, passbook_state: p.sheetState, updated_at: new Date().toISOString() }).eq("id", p.saleId!).eq("stage", "in_process");
      out.cancelled!++; return;
    }
    const { data: unit } = await client.from("docs_units").select("id, year_model, make, model_variant, color, stock_state").eq("plate_no", p.plate).is("archived_at", null).order("arrival_date", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
    const lastPaid = p.payments.map((x) => x.date).filter((d): d is string => !!d).sort().pop() ?? p.soldOn;
    const to = unit && isRecentSale(lastPaid, today) ? carStateFor((unit.stock_state as string | null) ?? null, p.status) : null;
    if (unit && to) out.carStates.push({ plate: p.plate, from: (unit.stock_state as string | null) ?? null, to });
    if (dryRun) { if (p.action === "create") out.created++; else out.updated++; out.payments += p.payments.length; return; }
    if (unit && to) await client.from("docs_units").update({ stock_state: to, last_change_source: "sheet" }).eq("id", unit.id as string).eq("stock_state", (unit.stock_state as string | null) ?? "");
    const facts: Record<string, unknown> = { buyer: p.buyer, payment_status: p.status, payment_status_at: new Date().toISOString(), passbook_balance: p.sheetBalance, passbook_row: p.sheetRow, passbook_state: p.sheetState };
    if (p.agreedPrice !== null) facts.agreed_price = p.agreedPrice;
    if (p.soldOn) facts.sold_on = p.soldOn;
    if (p.financing) facts.financing = p.financing;
    let saleId = p.saleId;
    if (p.action === "create") {
      const car = unit ? [unit.year_model, unit.make, unit.model_variant, unit.color].filter(Boolean).join(" ") : null;
      const { data, error } = await client.from("car_sales").insert({ plate_no: p.plate, unit_id: unit?.id ?? null, car_text: car, route: "unknown", stage: "in_process", source: "sheet", source_key: p.sourceKey, ...facts }).select("id").single();
      if (error || !data) throw new Error(`The sale of ${p.plate} could not be made: ${error?.message}`);
      saleId = data.id as string; claimed.add(saleId); out.created++;
    } else {
      const { data: was } = await client.from("car_sales").select("source_key, buyer").eq("id", saleId!).maybeSingle();
      const key = (was?.source_key as string | null) ?? null;
      // another person takes the record over (the car sold again): the earlier buyer's address, contact and agent go (the Sold tab gives the agent again)
      const newBuyer = otherBuyer(was?.buyer as string | null, p.buyer) ? { address: null, contact: null, sales: null } : {};
      const detach = !key || key.startsWith("deal|") || key.startsWith("sheet|") ? { source: "sheet", source_key: p.sourceKey, deal_id: null } : {};
      const { error } = await client.from("car_sales").update({ ...facts, ...detach, ...newBuyer }).eq("id", saleId!);
      if (error) throw new Error(`The sale of ${p.plate} could not be updated: ${error.message}`);
      out.updated++;
    }
    // the row's payments belong to this sale only: another record may still hold them (an older import gave them to a cancelled buyer's record, DBQ1916)
    await client.from("car_sale_payments").delete().eq("sale_id", saleId!);
    await client.from("car_sale_payments").delete().eq("source_tab", sale.latest.tab).eq("source_row", sale.latest.row);
    const lines = [
      ...p.payments.map((x) => ({ sale_id: saleId, plate_no: x.plate, stage: x.stage, bank: x.bank || null, paid_on: x.date, amount: x.amount, ar_no: x.arNo || null, source_tab: x.tab, source_row: x.row })),
      ...(p.tradeIn?.value ? [{ sale_id: saleId, plate_no: p.plate, stage: "trade_in", bank: null, paid_on: p.tradeIn.date ?? p.soldOn, amount: p.tradeIn.value, ar_no: null, source_tab: sale.latest.tab, source_row: sale.latest.row }] : []),
    ];
    if (lines.length) {
      const { error } = await client.from("car_sale_payments").insert(lines);
      if (error) throw new Error(`The payments of ${p.plate} could not be saved: ${error.message}`);
    }
    out.payments += lines.length;
  }
}
