// What Gold Aces sends the sheet grokbot (Docs/SOLD_SHEET_GROKBOT.md): the events, the papers, the details from Gold Aces' records, and the job they become. Pure.

export const KINDS = ["new_sale", "transferred_cr", "transferred_orcr", "release", "message", "correction"] as const;
export type SoldSheetKind = (typeof KINDS)[number];
export const KIND_LABEL: Record<SoldSheetKind, string> = {
  new_sale: "A new sale (fill the row)",
  transferred_cr: "The transferred CR is back",
  transferred_orcr: "The transferred OR/CR is back (docs on hand)",
  release: "Released to the client",
  message: "A message to the grokbot",
  correction: "A correction from Gold Aces' records",
};

/** The cells a correction can set, by what Gold Aces calls them (the grokbot knows their columns: A sales agent, V agreed price, W date sold, X buyer). */
export const CORRECTABLE = ["sales_agent", "date_sold", "agreed_price", "buyer"] as const;
export type Correctable = (typeof CORRECTABLE)[number];
export const CORRECTABLE_LABEL: Record<Correctable, string> = { sales_agent: "Sales agent", date_sold: "Date sold", agreed_price: "Agreed price", buyer: "Buyer" };

export const DOCS = ["cr", "or", "buyer_id", "deed", "secretary_certificate", "release_note", "other"] as const;
export type SoldSheetDoc = (typeof DOCS)[number];

export interface SoldSheetDetails {
  sales_agent: string | null; date_sold: string | null; transmission: string | null; agreed_price: number | null; buyer_address: string | null;
  row: number | null; between: [number, number] | null; replace: boolean; note: string | null;
  /** a release: the day the originals went out, and to whom (the buyer, or the financing company) */
  released_on?: string | null; released_to?: string | null;
  /** the photos this request sent (folder_files ids): the same photos are not sent twice */
  file_ids?: string[];
  /** a correction: the cells to write, with their values (a person's message is in `note`) */
  set?: Partial<Record<Correctable, string | number>>;
}

export interface JobFile { file_id: string; name: string; doc: SoldSheetDoc; url: string }

/** The job the sheet grokbot receives (the fields after job_id, action, today, callback_url and sheet_id, which the queue adds). */
export function jobFields(r: { plate: string; kind: SoldSheetKind; details: SoldSheetDetails; requestedBy: string | null }, files: JobFile[]): Record<string, unknown> {
  return {
    kind: r.kind, plate: r.plate, row: r.details.row, between: r.details.between, replace: r.details.replace,
    sales_agent: r.details.sales_agent, date_sold: r.details.date_sold, transmission: r.details.transmission, agreed_price: r.details.agreed_price, buyer_address: r.details.buyer_address,
    note: r.details.note, requested_by: r.requestedBy, files,
    ...(r.kind === "release" ? { released_on: r.details.released_on ?? null, released_to: r.details.released_to ?? null } : {}),
    ...(r.kind === "correction" ? { set: r.details.set ?? {} } : {}),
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
