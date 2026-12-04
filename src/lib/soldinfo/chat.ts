import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SOLD_INFO_SHEET_ID } from "@/lib/dashboard/sheets";
import { enqueueJob, SOLD_SHEET_ACTION } from "@/lib/grokbot/client";
import { defaultGrokbotDeps } from "@/lib/grokbot/store";
import { normalizePlate } from "@/lib/rules/plate";
import { createAdminClient } from "@/lib/supabase/admin";
import { dateSoldForSheet } from "@/lib/sales/sold-follow-server";
import { differences, type Difference } from "./chat-plan";
import { soldInfoOf } from "./copy-server";
import { CORRECTABLE_LABEL, jobFields, type Correctable, type SoldSheetDetails, type SoldSheetKind } from "./request-plan";

// Talking to the SOLD INFORMATION sheet grokbot from a car's Sale and transfer tab (Documentation and the Admins): a message in plain words, or a
// correction of named cells from MAD's records. Each is one request and one grokbot job, answered like the automatic ones (requests.ts).

const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
type Actor = { id: string; name: string | null };
export type Sent = { ok: true; message: string } | { ok: false; message: string };

const BLANK: SoldSheetDetails = { sales_agent: null, date_sold: null, transmission: null, agreed_price: null, buyer_address: null, row: null, between: null, replace: false, note: null };

/** One request to the grokbot about this car's row (the row MAD last copied, so the grokbot writes the right one). */
async function send(plate: string, kind: Extract<SoldSheetKind, "message" | "correction">, extra: Partial<SoldSheetDetails>, actor: Actor): Promise<Sent> {
  const client = db(), key = normalizePlate(plate);
  const row = (await soldInfoOf(key).catch(() => []))[0]?.rowNo ?? null;
  const details: SoldSheetDetails = { ...BLANK, row, ...extra };
  const { data: req, error } = await client.from("sold_sheet_requests").insert({ plate_no: key, kind, details, status: "draft", created_by: actor.id }).select("id").single();
  if (error || !req) return { ok: false, message: /kind_check/.test(error?.message ?? "") ? "The database needs migration 91 first." : `Could not save it: ${error?.message ?? "unknown"}` };
  const deps = defaultGrokbotDeps();
  if (!deps.config) {
    await client.from("sold_sheet_requests").update({ status: "waiting" }).eq("id", req.id as string);
    return { ok: true, message: "Saved. The sheet grokbot is not connected on this server yet: it goes once it is." };
  }
  try {
    const { jobId } = await enqueueJob(SOLD_SHEET_ACTION, jobFields({ plate: key, kind, details, requestedBy: actor.name }, []), deps, { sheetId: SOLD_INFO_SHEET_ID, plate: key, createdBy: actor.id });
    await client.from("sold_sheet_requests").update({ status: deps.config.lines?.sold_sheet ? "sent" : "waiting", job_id: jobId, sent_at: new Date().toISOString() }).eq("id", req.id as string);
    return { ok: true, message: "Sent to the sheet grokbot. Its answer shows here." };
  } catch (e) {
    const reason = e instanceof Error ? e.message : "could not queue it";
    await client.from("sold_sheet_requests").update({ status: "failed", error: reason }).eq("id", req.id as string);
    return { ok: false, message: `Not sent: ${reason}` };
  }
}

/** A message in the person's own words ("the date sold is 11/26, not 11/27"). */
export const sendSheetMessage = (plate: string, text: string, actor: Actor) => send(plate, "message", { note: text.trim().slice(0, 1000) }, actor);

/** Write these cells of the car's row, with these values (from MAD's records or chosen by the person). */
export async function sendCorrection(plate: string, set: Partial<Record<Correctable, string | number>>, actor: Actor, note?: string): Promise<Sent> {
  const said = Object.entries(set).map(([k, v]) => `${CORRECTABLE_LABEL[k as Correctable]}: ${v}`).join(", ");
  return send(plate, "correction", { set, note: note?.trim() || `Please write ${said} in this car's row.` }, actor);
}

/** The car's latest sale record (not a reference row, not cancelled). */
async function saleRow(plate: string) {
  const { data } = await db().from("car_sales").select("id, sales, sold_on, agreed_price, buyer").eq("plate_no", plate).eq("is_reference", false).neq("stage", "cancelled").order("sold_on", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  return data as { id: string; sales: string | null; sold_on: string | null; agreed_price: number | null; buyer: string | null } | null;
}

/** The sales agent of the sale: saved on MAD's sale record, and written in the sheet by the grokbot. */
export async function setSalesAgent(plate: string, agent: string, actor: Actor): Promise<Sent> {
  const key = normalizePlate(plate), name = agent.trim().toUpperCase().slice(0, 40);
  if (!name) return { ok: false, message: "Choose the sales agent." };
  const sale = await saleRow(key);
  if (!sale) return { ok: false, message: "This car has no sale record in MAD yet." };
  const { error } = await db().from("car_sales").update({ sales: name, edited_in_app: true, updated_by: actor.id, updated_at: new Date().toISOString() }).eq("id", sale.id);
  if (error) return { ok: false, message: `Could not save: ${error.message}` };
  const sent = await sendCorrection(key, { sales_agent: name }, actor);
  return sent.ok ? { ok: true, message: `${name} is the sales agent. ${sent.message}` } : { ok: true, message: `${name} is saved in MAD. The sheet was not told: ${sent.message}` };
}

/** Take the sheet's value into MAD's sale record (the sheet had it right). */
export async function takeSheetValue(plate: string, field: Correctable, actor: Actor): Promise<Sent> {
  const key = normalizePlate(plate);
  const [row] = await soldInfoOf(key);
  const sale = await saleRow(key);
  if (!row || !sale) return { ok: false, message: "The sheet's row or MAD's sale record is missing." };
  const patch = field === "sales_agent" ? { sales: row.agent || null } : field === "date_sold" ? { sold_on: row.dateSold } : field === "agreed_price" ? { agreed_price: row.agreedPrice } : { buyer: row.buyer || null };
  const { error } = await db().from("car_sales").update({ ...patch, edited_in_app: true, updated_by: actor.id, updated_at: new Date().toISOString() }).eq("id", sale.id);
  return error ? { ok: false, message: `Could not save: ${error.message}` } : { ok: true, message: `MAD now has the sheet's ${CORRECTABLE_LABEL[field].toLowerCase()}.` };
}

/** The sales agent MAD has for this car's sale (null: none written yet). */
export const madSalesAgent = async (plate: string): Promise<string | null> => (await saleRow(normalizePlate(plate)))?.sales ?? null;

/** What the sheet and MAD say differently about this car's sale. */
export async function sheetVsMad(plate: string): Promise<Difference[]> {
  const key = normalizePlate(plate);
  const [[row], sale] = await Promise.all([soldInfoOf(key).catch(() => []), saleRow(key)]);
  if (!row || !sale) return [];
  const soldOn = await dateSoldForSheet(key, sale.buyer, sale.sold_on); // compared the way the sheet counts it: the release day once there is one
  return differences({ agent: row.agent, dateSold: row.dateSold, agreedPrice: row.agreedPrice, buyer: row.buyer }, { sales: sale.sales, soldOn, agreedPrice: sale.agreed_price === null ? null : Number(sale.agreed_price), buyer: sale.buyer });
}

/** The names to choose a sales agent from: those already in the sheet and in MAD's sales, most used first. */
export async function salesAgents(): Promise<string[]> {
  const client = db();
  const [{ data: sheet }, { data: mad }] = await Promise.all([
    client.from("sheet_sold_info_rows").select("sales_agent").neq("sales_agent", "").limit(1000),
    client.from("car_sales").select("sales").not("sales", "is", null).limit(1000),
  ]);
  const count = new Map<string, number>();
  for (const n of [...(sheet ?? []).map((r) => r.sales_agent as string), ...(mad ?? []).map((r) => r.sales as string)]) {
    const k = String(n ?? "").trim().toUpperCase();
    if (k && k.length <= 20 && !/\d/.test(k)) count.set(k, (count.get(k) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 30);
}

export interface ChatLine { id: string; at: string; who: string | null; kind: SoldSheetKind; text: string; status: string; reply: string | null; flags: string[]; error: string | null }

/** The conversation with the sheet grokbot about this car, oldest first: what MAD or a person sent, and what the grokbot answered. */
export async function loadSheetChat(plate: string, limit = 30): Promise<ChatLine[]> {
  const client = db(), key = normalizePlate(plate);
  const { data } = await client.from("sold_sheet_requests").select("id, kind, details, status, summary, flags, error, created_at, created_by").eq("plate_no", key).neq("status", "draft").order("created_at", { ascending: false }).limit(limit);
  if (!data?.length) return [];
  const ids = [...new Set(data.map((r) => r.created_by as string | null).filter((x): x is string => !!x))];
  const { data: people } = ids.length ? await client.from("profiles").select("id, full_name").in("id", ids) : { data: [] as { id: string; full_name: string | null }[] };
  const name = new Map((people ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? "Someone"]));
  const said: Record<string, string> = { new_sale: "New sale: the papers and the sale were sent.", transferred_cr: "The transferred CR is back (photo sent).", transferred_orcr: "The transferred OR/CR is back (photos sent).", release: "The originals were released." };
  return data.reverse().map((r) => {
    const d = (r.details ?? {}) as SoldSheetDetails;
    const text = r.kind === "message" || r.kind === "correction" ? d.note ?? "" : r.kind === "release" && d.released_on ? `${said.release} ${d.released_on}${d.released_to ? `, to ${d.released_to}` : ""}.` : said[r.kind as string] ?? String(r.kind);
    return { id: r.id as string, at: r.created_at as string, who: r.created_by ? name.get(r.created_by as string) ?? "Someone" : null, kind: r.kind as SoldSheetKind, text, status: r.status as string, reply: (r.summary as string | null) ?? null, flags: (r.flags as string[]) ?? [], error: (r.error as string | null) ?? null };
  });
}
