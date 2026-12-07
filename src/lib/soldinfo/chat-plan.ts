// The car's row of SOLD INFORMATION next to MAD's own sale record, and the transfer steps the sheet's colours and remarks tell. Pure (tested).
import type { Correctable } from "./request-plan";

export interface SheetSide { agent: string; dateSold: string | null; agreedPrice: number | null; buyer: string }
export interface MadSide { sales: string | null; soldOn: string | null; agreedPrice: number | null; buyer: string | null }
export interface Difference { field: Correctable; sheet: string; mad: string }

const words = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);

/**
 * Where the sheet and MAD say different things about the same sale. A value only one side has is a difference too (the other side can take it).
 * The buyer is the same when every word MAD has is in the sheet's name ("EDGAR BUTON" and "EDGAR ARSONADO BUTON").
 */
export function differences(sheet: SheetSide, mad: MadSide): Difference[] {
  const out: Difference[] = [];
  const agentS = sheet.agent.trim().toUpperCase(), agentM = (mad.sales ?? "").trim().toUpperCase();
  if (agentS !== agentM && (agentS || agentM)) out.push({ field: "sales_agent", sheet: agentS, mad: agentM });
  if ((sheet.dateSold ?? "") !== (mad.soldOn ?? "") && (sheet.dateSold || mad.soldOn)) out.push({ field: "date_sold", sheet: sheet.dateSold ?? "", mad: mad.soldOn ?? "" });
  if ((sheet.agreedPrice ?? null) !== (mad.agreedPrice ?? null) && (sheet.agreedPrice !== null || mad.agreedPrice !== null)) out.push({ field: "agreed_price", sheet: sheet.agreedPrice === null ? "" : String(sheet.agreedPrice), mad: mad.agreedPrice === null ? "" : String(mad.agreedPrice) });
  const bS = words(sheet.buyer), bM = words(mad.buyer);
  const sameBuyer = bM.length > 0 && bM.every((w) => bS.includes(w)) || bS.length > 0 && bS.every((w) => bM.includes(w));
  if (!sameBuyer && (bS.length || bM.length)) out.push({ field: "buyer", sheet: sheet.buyer.trim().toUpperCase(), mad: (mad.buyer ?? "").trim().toUpperCase() });
  return out;
}

export interface SheetRowText { state: string; remarks: string; needToDo: string; daily: string; next: string; liaison: string; liaisonStatus: string; docStatus: string; dateSold: string | null }
/** Each step the sheet shows as done, with its day when the remarks give it (null: done, day not written). */
export interface SheetSteps { out: { on: string | null } | null; back: { on: string | null } | null; released: { on: string | null; to: string | null } | null }

/** "10/23/26", "10/23/2026" or "11/23" (the year of the sale, or the next one when the month comes before it) → YYYY-MM-DD. */
export function dayOf(text: string, saleDay: string | null): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(text.trim());
  if (!m) return null;
  const month = Number(m[1]), day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number((saleDay ?? "").slice(0, 4)) || new Date().getUTCFullYear();
  if (!m[3] && saleDay && month < Number(saleDay.slice(5, 7))) year += 1; // "01/05" after a December sale is the next January
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const DAY = String.raw`(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)`;

/**
 * The steps of the transfer the sheet tells, from its remarks and its colour (how the documentation staff write them today):
 *   "LTO - SUBMITTED TO JEP ON 10/23/26", "ORIG DOCS AT S' JEP FOR TRANSFER 10/16/26"  → with the liaison since that day
 *   "11/23 DOCS ON HAND"                                                            → back at MAD that day
 *   "11/28/2026 RELEASE TO CLIENT", "11/24/26 RECEIVED BY GDFI STEF"                 → released that day (to whom, when written)
 * Yellow means the papers are with Sir Jep (when the remarks name him and say nothing of docs on hand) or back with MAD; green means released.
 * A colour with no dated remark still counts, without a day. Each later step means the earlier ones are done too.
 */
export function sheetSteps(r: SheetRowText): SheetSteps {
  const text = [r.docStatus, r.liaison, r.liaisonStatus, r.remarks, r.needToDo, r.daily, r.next].filter(Boolean).join(" / ").toUpperCase();
  // the liaison is Sir Jep or Sir Leo
  const outM = new RegExp(String.raw`(?:SUBMITTED TO|AT|TO)\s+(?:S'?\s*)?(?:JEP|LEO)(?: ON)?(?: FOR TRANSFER)?\s*${DAY}`).exec(text);
  // "11/23 DOCS ON HAND" or the bot's "NER9658 11/27/26 DOCS ON HAND", else "ORIG DOCS ON HAND" with no day (a dated one wins wherever it is written)
  const backM = new RegExp(String.raw`${DAY}\s*(?:ORIG(?:INAL)?\s+)?DOCS ON HAND`).exec(text) ?? /(?:ORIG(?:INAL)?\s+)?DOCS ON HAND/.exec(text);
  // "11/28/2026 RELEASE TO CLIENT", "11/24/26 RECEIVED BY GDFI STEF", "09/16/2026 ORIG DOCS RECEIVED BY CLIENT", and the typos staff make ("RECIEVD", "RECEIVED GDFI")
  const relM = new RegExp(String.raw`${DAY}\s*(?:(?:ORIG(?:INAL)?\s+)?DOCS\s+)?(?:RELEASED?|RECEIVED|RECIEVED|RECIEVD|RECIVED|CLAIMED)\s*(?:TO|BY)?\s*([^/]*)`).exec(text)
    ?? new RegExp(String.raw`${DAY}\s*(CLIENT|BUYER)\s+(?:RECEIVED|RECIEVED|RECIEVD|CLAIMED)`).exec(text); // "10/26/26 CLIENT RECEIVED ORIGINAL DOCS"
  const mentionsJep = /\b(?:JEP|LEO)\b/.test(text); // with a liaison
  const released = relM ? { on: dayOf(relM[1], r.dateSold), to: relM[2].trim().replace(/\s+/g, " ").slice(0, 70) || null } : r.state === "released" ? { on: null, to: null } : null;
  const yellow = r.state === "transferred";
  const back = backM ? { on: backM[1] ? dayOf(backM[1], r.dateSold) : null } : released || (yellow && !mentionsJep) ? { on: null } : null;
  const out = outM ? { on: dayOf(outM[1], r.dateSold) } : back || (yellow && mentionsJep) ? { on: null } : null;
  return { out, back, released };
}
