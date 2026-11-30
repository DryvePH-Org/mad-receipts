import { normPlate } from "@/lib/sold/parse";

// What a person sends the sheet grokbot from MAD, checked before anything is saved, and the job it becomes (Docs/SOLD_SHEET_GROKBOT.md). Pure.

export const KINDS = ["new_sale", "transferred_cr", "transferred_orcr", "release"] as const;
export type SoldSheetKind = (typeof KINDS)[number];
export const KIND_LABEL: Record<SoldSheetKind, string> = {
  new_sale: "A new sale (fill the row)",
  transferred_cr: "The transferred CR is back",
  transferred_orcr: "The transferred OR/CR is back (docs on hand)",
  release: "Released to the client",
};

export const DOCS = ["cr", "or", "buyer_id", "deed", "secretary_certificate", "release_note", "other"] as const;
export type SoldSheetDoc = (typeof DOCS)[number];
export const DOC_LABEL: Record<SoldSheetDoc, string> = {
  cr: "CR", or: "OR", buyer_id: "Buyer's ID", deed: "Deed of sale", secretary_certificate: "Secretary's Certificate", release_note: "Release note", other: "Other",
};
/** What each event usually needs, so the form can say what is missing. */
export const NEEDS: Record<SoldSheetKind, SoldSheetDoc[]> = { new_sale: ["cr", "or", "buyer_id"], transferred_cr: ["cr"], transferred_orcr: ["or", "cr"], release: ["release_note"] };

export interface SoldSheetDetails {
  sales_agent: string | null; date_sold: string | null; transmission: string | null; agreed_price: number | null; buyer_address: string | null;
  row: number | null; between: [number, number] | null; replace: boolean; note: string | null;
}

const text = (v: unknown, max: number) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s ? s.slice(0, max) : null; };

/** The form's answers, checked. A new sale needs the sales agent and the date sold, as the grokbot asks for them in the chat today. */
export function checkRequest(input: Record<string, unknown>): { ok: true; plate: string; kind: SoldSheetKind; details: SoldSheetDetails } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const plate = normPlate(input.plate);
  if (!/^[A-Z0-9]{5,8}$/.test(plate)) errors.plate = "Type the whole plate number, like NKF 4771.";
  const kind = String(input.kind ?? "") as SoldSheetKind;
  if (!KINDS.includes(kind)) errors.kind = "Choose what happened.";
  const date = text(input.date_sold, 10);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.date_sold = "Choose the date sold.";
  const priceText = text(input.agreed_price, 20);
  const price = priceText ? Number(priceText.replace(/[₱,\s]/g, "")) : null;
  if (priceText && (!Number.isFinite(price) || price! <= 0 || price! > 50_000_000)) errors.agreed_price = "Type the agreed price as a number, like 460000.";
  const trans = text(input.transmission, 10)?.toUpperCase() ?? null;
  if (trans && !["AT", "MT", "CVT"].includes(trans)) errors.transmission = "Choose AT, MT or CVT.";
  const rowText = text(input.row, 6), fromText = text(input.between_from, 6), toText = text(input.between_to, 6);
  const row = rowText ? Number(rowText) : null;
  if (rowText && (!Number.isInteger(row) || row! < 2)) errors.row = "Type a row number of the sheet.";
  const between: [number, number] | null = fromText && toText ? [Number(fromText), Number(toText)] : null;
  if ((fromText || toText) && (!between || !between.every((n) => Number.isInteger(n) && n >= 2) || between[1] !== between[0] + 1)) errors.between = "Type two rows next to each other, like 310 and 311.";
  if (row && between) errors.row = "Choose a row or a place between two rows, not both.";
  if (kind === "new_sale") {
    if (!text(input.sales_agent, 40)) errors.sales_agent = "Type the sales agent.";
    if (!date) errors.date_sold = "Choose the date sold.";
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true, plate, kind,
    details: {
      sales_agent: text(input.sales_agent, 40)?.toUpperCase() ?? null, date_sold: date, transmission: trans, agreed_price: price, buyer_address: text(input.buyer_address, 300),
      row, between, replace: input.replace === true || input.replace === "on" || input.replace === "true", note: text(input.note, 500),
    },
  };
}

export interface JobFile { file_id: string; name: string; doc: SoldSheetDoc; url: string }

/** The job the sheet grokbot receives (the fields after job_id, action, today, callback_url and sheet_id, which the queue adds). */
export function jobFields(r: { plate: string; kind: SoldSheetKind; details: SoldSheetDetails; requestedBy: string | null }, files: JobFile[]): Record<string, unknown> {
  return {
    kind: r.kind, plate: r.plate, row: r.details.row, between: r.details.between, replace: r.details.replace,
    sales_agent: r.details.sales_agent, date_sold: r.details.date_sold, transmission: r.details.transmission, agreed_price: r.details.agreed_price, buyer_address: r.details.buyer_address,
    note: r.details.note, requested_by: r.requestedBy, files,
  };
}

export interface SoldSheetAnswer { summary: string | null; flags: string[]; row: number | null; did: string | null }

/** The grokbot's answer, read forgivingly: the summary and the flags are what the person sees. */
export function readAnswer(result: unknown): SoldSheetAnswer {
  const r = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const inner = r.result && typeof r.result === "object" ? (r.result as Record<string, unknown>) : r;
  const flags = Array.isArray(inner.flags) ? inner.flags.filter((f): f is string => typeof f === "string").map((f) => f.slice(0, 400)).slice(0, 30) : [];
  const row = Number(inner.row);
  return { summary: typeof inner.summary === "string" ? inner.summary.slice(0, 2000) : null, flags, row: Number.isInteger(row) && row > 0 ? row : null, did: typeof inner.did === "string" ? inner.did.slice(0, 20) : null };
}
