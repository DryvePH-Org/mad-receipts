import "server-only";
import { z } from "zod";
import { visionJson } from "@/lib/voice/groq";
import { grokConfigured, grokVisionJson } from "@/lib/voice/xai";
import { sameName } from "./names";
import { RAW_TYPES, type Detection } from "./types";

/** What the picture reader returns for one photo or scanned page. */
export interface Reading {
  /** degrees clockwise the picture must be turned to be upright (0, 90, 180 or 270); only for showing it */
  rotation: 0 | 90 | 180 | 270;
  /** false when the picture is too blurry, dark or cut off to say what it is */
  legible: boolean;
  detections: Detection[];
  notes: string | null;
}

const text = z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : typeof v === "number" ? String(v) : null), z.string().nullable()).default(null);
const confidence = z.preprocess((v) => { const n = typeof v === "number" ? v : Number(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5; }, z.number());
const doc = z.object({
  type: z.preprocess((v) => (typeof v === "string" && (RAW_TYPES as readonly string[]).includes(v) ? v : "other"), z.enum(RAW_TYPES)),
  confidence,
  document_number: text, plate: text, motor_no: text, chassis_no: text,
  copy: z.preprocess((v) => (v === "original" || v === "photocopy" ? v : null), z.enum(["original", "photocopy"]).nullable()).default(null),
  defects: z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x: string) => x.trim().slice(0, 80)).slice(0, 5) : []), z.array(z.string())).default([]),
  valid_until: z.preprocess((v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null), z.string().nullable()).default(null), lender_name: text,
  amount: z.preprocess((v) => { const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[₱,\s]|php/gi, "")); return Number.isFinite(n) && n > 0 && n < 1e9 ? Math.round(n * 100) / 100 : null; }, z.number().nullable()).default(null),
  document_date: z.preprocess((v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null), z.string().nullable()).default(null),
  or_kind: z.preprocess((v) => (v === "registration" || v === "last" ? v : null), z.enum(["registration", "last"]).nullable()).default(null),
  deed_kind: z.preprocess((v) => (v === "open" || v === "closed" ? v : null), z.enum(["open", "closed"]).nullable()).default(null),
  notarized: z.preprocess((v) => (v === true || v === "true" || v === "yes" ? true : v === false || v === "false" || v === "no" ? false : null), z.boolean().nullable()).default(null),
  owner_name: text, holder_name: text, seller_name: text, buyer_name: text, secretary_name: text, representative_name: text, id_type: text,
});
const rotation = z.preprocess((v) => { const n = Number(v); return [0, 90, 180, 270].includes(n) ? n : 0; }, z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])).default(0);
/**
 * Where the top of the writing points in the picture as it is. A picture model says this far more reliably than "how many degrees clockwise"
 * (it mixed up the two sideways turns and often answered 0 for an upside-down page), so MAD works the turn out itself.
 */
const TOP_TO_TURN = { up: 0, right: 270, down: 180, left: 90 } as const;
const top = z.preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase() : null), z.enum(["up", "right", "down", "left"]).nullable()).catch(null).default(null);
const Reply = z.object({ top, rotation, legible: z.boolean().catch(true), documents: z.preprocess((v) => (Array.isArray(v) ? v.slice(0, 4) : []), z.array(doc)).default([]), notes: text });

export const readerPrompt = () => `You look at one photo (or one scanned page) from the document folder of a car sold in the Philippines, and say which documents it shows.

Return ONLY a JSON object:
{
  "legible": true,
  "top": "up",
  "documents": [
    { "type": "...", "confidence": 0.0-1.0, "copy": "original", "defects": [], "document_number": null, "plate": null, "motor_no": null, "chassis_no": null,
      "owner_name": null, "holder_name": null, "seller_name": null, "buyer_name": null, "secretary_name": null, "representative_name": null, "id_type": null, "valid_until": null, "lender_name": null, "or_kind": null, "deed_kind": null, "notarized": null, "amount": null, "document_date": null }
  ],
  "notes": "one short sentence if something is unusual, else null"
}

"type" is exactly one of:
- "official_receipt": the LTO (Land Transportation Office) "Official Receipt", a receipt of payment for registration. It has a payor, an amount, a barcode or QR code. Both kinds are "official_receipt": tell them apart in "or_kind".
- "certificate_of_registration": the LTO "Certificate of Registration" (CR): file number, plate number, engine/motor number, chassis number, make, body type, year model, registered owner.
- "government_id": a driver's license, passport, UMID, PhilID, SSS, voter's ID, PRC, postal ID, company ID or any ID card with a photo.
- "deed_of_sale": a Deed of Sale or Deed of Absolute Sale of a motor vehicle, between a seller and a buyer. Tell open from closed in "deed_kind".
- "chattel_cancellation": a Release or Cancellation of Chattel Mortgage, or a Release of Mortgage, usually from a bank or financing company.
- "promissory_note": a Promissory Note.
- "secretary_certificate": a Secretary's Certificate (a company's secretary certifies a board resolution and names who may sign).
- "board_resolution": a Board Resolution.
- "acknowledgement_receipt": the dealership's own yellow "ACKNOWLEDGEMENT OF PAYMENT" form (Manila Auto Display), with a red number, "Received from", the sum of pesos and the vehicle described. It is mostly handwritten. Put the buyer on it in "buyer_name", its red number in "document_number", the sum of money received in "amount" and its date in "document_date".
- "transmittal_receipt": a "Transmittal Receipt" or acknowledgement of the papers handed over with a car, a checklist of documents (CR, OR, deed...).
- "stencil": a stencil: the chassis number or engine number copied by rubbing or tracing it from the car onto a paper (or a photo of the stamped number on the car). It shows a long number of letters and digits, usually with a car-sized frame or tape marks. Put the number in "chassis_no" or "motor_no" as printed, and the plate if one is written.
- "spa": a Special Power of Attorney (SPA): a notarized paper in which one person authorises another to sign or sell for them.
- "ex_oficio_sheriff": a document of the Ex-Oficio Sheriff (a sheriff's certificate or deed of a foreclosure or auction sale of the car).
- "voluntary_documents": a voluntary surrender or voluntary documents paper (the owner voluntarily hands the car and papers to the bank or financing company).
- "secretary_certificate_jfp": a Secretary's Certificate of JFP together with its Amended Articles of Incorporation (company papers naming JFP).
- "notarized_undertaking": a notarized Undertaking to change the name (the registration will be changed to a new owner's name).
- "sec_document": a document from the Securities and Exchange Commission (SEC): a registration or certificate of incorporation, or SEC-stamped articles.
- "other": anything else, or a picture that is not a document.

Rules:
- One photo can show MORE THAN ONE document (an LTO official receipt and the certificate of registration are often photographed together on one sheet, one above the other): list each one separately. Documents can be rotated or at an angle: still read them.
- The photo may be sideways or upside down (the picture is not turned for you): turn it in your head and read it the right way up. Read every character slowly; a number you cannot read in full is null, never a shortened or guessed one.
- "top": look at the picture exactly as it is, without turning it, and say where the TOP of the main writing points: "up" when the writing reads normally, "down" when the letters are upside down, "right" when the lines of text run from top to bottom (the tops of the letters face the right edge of the picture), "left" when they run from bottom to top (the tops of the letters face the left edge). Decide from the big printed title and the printed lines (for example "LAND TRANSPORTATION OFFICE", "CERTIFICATE OF REGISTRATION", "DEED OF ABSOLUTE SALE"), not from a stamp, a signature or handwriting in a margin. Check it twice: an upside-down page is "down", never "up".
- "copy": "original" for the paper itself (colour, security pattern, real signatures and stamps, the paper is photographed), "photocopy" for a xerox or black-and-white copy or a screenshot or print of a scan. null if you cannot tell.
- "defects": a short list (at most 5) of real problems you can SEE on this document: "torn", "cut off", "blurry", "glare", "stained", "folded", "missing signature", "missing stamp", "altered or written over", "partly covered". Empty list when it looks fine. Do not invent any.
- Fill a detail only if you can read it with confidence. NEVER guess or invent. Otherwise null.
- "plate": ONLY a vehicle plate number, letters then digits like "NBR 9511" or "ABC 1234" (it is not the MV file number, CR number, OR number, transaction number or conduction sticker, and not an engine or chassis number). The plate box on an old certificate of registration is often EMPTY: then it is null. On an LTO payment slip it is written after "Plate No:". null if you cannot see a plate. "motor_no" is the engine or motor number. "chassis_no" is the chassis or VIN.
- "document_number": the number that identifies THIS document (the CR number, the OR number, the ID number, the note number). null if none is readable.
- "owner_name": the registered owner on a certificate of registration or official receipt. "holder_name": the name of the person on an ID. "seller_name" and "buyer_name": the parties on a deed of sale. "secretary_name": who signs a secretary's certificate as the corporate secretary. "representative_name": the person the certificate or resolution authorises to sign or sell for the company. "id_type": for example "Driver's license" or "UMID".
- "valid_until": ONLY for an official receipt or an LTO payment slip: the date the registration is valid until, as YYYY-MM-DD. Look for "valid until", "registration valid until", "expiry", "due for renewal", or the END of the "period covered" ("01/2026 to 01/2027" gives 2027-01-01). For a month only ("02/2027" or "February 2027") give the first day, 2027-02-01. null on every other document, or when no such date is printed: never work it out yourself.
- "amount": ONLY for an "acknowledgement_receipt": the sum of money received, as a plain number in pesos with no peso sign, commas or words (for "Php 150,000.00" give 150000). null if you cannot read it in full, and null on every other document.
- "document_date": ONLY for an "acknowledgement_receipt" (the date written on it) or an "official_receipt" (the date the receipt was issued, the payment date, usually printed beside "Date" near the OR number), as YYYY-MM-DD. null if you cannot read it in full, and null on every other document.
- "or_kind": ONLY for an "official_receipt". "registration" for the big Official Receipt of the registration (a full-page or large receipt, with the amounts of the registration fees and the vehicle details). "last" for the last OR: the small receipt (a slip or half page) of the latest renewal payment. null if you cannot tell, and null on every other document.
- "deed_kind": ONLY for a "deed_of_sale". "open" when the buyer's line is blank (only the seller signed). "closed" when the buyer is named and the deed is notarized (a notary's seal and details are on it). null if you cannot tell, and null on every other document.
- "notarized": ONLY for a "deed_of_sale": true when the deed is notarized, meaning the notary's acknowledgement is filled in (a notary public's name, signature and stamp or seal, with the doc no., page no., book no., series of the year, commission or roll details); false when the page that should carry the notarial acknowledgement shows none of these, or has the notary block blank; null when you cannot tell (only the first page is shown, or it is too blurry), and null on every other document.
- "lender_name": ONLY for a chattel mortgage, a release or cancellation of chattel mortgage, or a promissory note: the bank or financing company named as mortgagee or lender, as printed (for example "EASTWEST BANK", "JACCS FINANCE PHILIPPINES"). null otherwise.
- Copy names as printed (any order, any capitals). Do not complete or correct them.
- "confidence" is how sure you are about the TYPE: 0.9 or more when the title is clearly readable, lower when you are inferring it from the layout.
- If the picture is too blurry, dark, glared or cut off to tell what it is, set "legible" to false and "documents" to [].`;

/** Only something shaped like a Philippine plate is kept (3 letters then 2-5 digits, or the older digits then letters); a file or engine number the reader mistook for a plate is dropped. */
export function cleanPlate(v: string | null | undefined): string | null {
  const s = (v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]{2,3}\d{2,5}$/.test(s) || /^\d{3,4}[A-Z]{2,3}$/.test(s) ? (v ?? "").trim() : null;
}

export class ReaderError extends Error {}

const parse = (raw: string): unknown => { try { return JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "")); } catch { return undefined; } };

/**
 * The same document listed twice in one photo (it happens: an OR and a CR each came back twice) is one document.
 * Two IDs with different names stay two IDs, and so do two different cards of one person (different numbers); the same card twice is one.
 */
/** Two readings of an ID are one card only if their numbers agree (or one has none): a passport and a driver's license of one person are two. */
const sameIdNumber = (a: string | null | undefined, b: string | null | undefined) => { const x = (a ?? "").replace(/\W/g, "").toUpperCase(), y = (b ?? "").replace(/\W/g, "").toUpperCase(); return !x || !y || x === y; };

export function mergeRepeats(list: Detection[]): Detection[] {
  const out: Detection[] = [];
  for (const d of list) {
    const same = out.find((x) => x.type === d.type && (d.type === "government_id" ? (sameName(x.holderName, d.holderName) || (!x.holderName && !d.holderName)) && sameIdNumber(x.documentNumber, d.documentNumber) : d.type === "other" ? false : true));
    if (!same) { out.push({ ...d }); continue; }
    for (const key of Object.keys(d) as (keyof Detection)[]) {
      if (key === "type") continue;
      if (key === "confidence") same.confidence = Math.max(same.confidence, d.confidence);
      else if ((same[key] === null || same[key] === undefined) && d[key] != null) (same as unknown as Record<string, unknown>)[key] = d[key];
    }
  }
  return out;
}

/** An answer (already parsed from JSON) turned into a Reading, or null when it is not a usable answer. Used for the picture models and for the grokbot. */
export function readingFromReply(raw: unknown): Reading | null {
  const parsed = Reply.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    legible: r.legible,
    rotation: r.top ? TOP_TO_TURN[r.top] : r.rotation, // an answer from before "top" (the grokbot until its routine is pasted again) still gives the turn
    notes: r.notes,
    detections: mergeRepeats(r.documents.map((d) => ({
      type: d.type, confidence: d.confidence, documentNumber: d.document_number, plate: cleanPlate(d.plate), motorNo: d.motor_no, chassisNo: d.chassis_no,
      copy: d.copy, defects: d.defects.length ? d.defects : null, ownerName: d.owner_name, holderName: d.holder_name, sellerName: d.seller_name, buyerName: d.buyer_name,
      secretaryName: d.secretary_name, representativeName: d.representative_name, idType: d.id_type, validUntil: d.valid_until, lender: d.lender_name, orKind: d.type === "official_receipt" ? d.or_kind : null, deedKind: d.type === "deed_of_sale" ? d.deed_kind : null, notarized: d.type === "deed_of_sale" ? d.notarized : null,
      amount: d.type === "acknowledgement_receipt" ? d.amount : null, documentDate: d.type === "acknowledgement_receipt" || d.type === "official_receipt" ? d.document_date : null,
    }))),
  };
}

/** The model call, injectable so the parsing can be tested without the network. */
export async function readDocument(
  image: { base64: string; mime: string },
  call: (system: string, user: string, dataUrl: string) => Promise<string> = (grokConfigured() ? grokVisionJson : visionJson),
): Promise<Reading> {
  const dataUrl = `data:${image.mime};base64,${image.base64}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reading = readingFromReply(parse(await call(readerPrompt(), "Which documents does this picture show?", dataUrl)));
    if (reading) return reading;
  }
  throw new ReaderError("The picture reader gave an answer that could not be understood.");
}

/**
 * A stand-in reader for local development and the browser tests (DOCS_FAKE_READER=1): it decides from the
 * file name, so no picture is sent anywhere. "cr-or", "id-Maria Lim", "deed-to-dealer", "secretary-cert"...
 */
export function fakeReading(filename: string, plate: string): Reading {
  const n = filename.toLowerCase();
  const d = (type: Detection["type"], over: Partial<Detection> = {}): Detection => ({ type, confidence: 0.95, plate, ...over });
  const detections: Detection[] = [];
  if (/(^|[^a-z])or([^a-z]|$)/.test(n) || n.includes("receipt")) detections.push(d("official_receipt", { documentNumber: `OR-${plate}` }));
  if (/(^|[^a-z])cr([^a-z]|$)/.test(n)) detections.push(d("certificate_of_registration", { documentNumber: `CR-${plate}`, ownerName: "LIM, MARIA LEONILA" }));
  const id = /id-([^.]+)/.exec(filename);
  if (id) detections.push({ type: "government_id", confidence: 0.9, holderName: id[1].replace(/_/g, " "), idType: "Driver's license" });
  if (n.includes("deed-dealer")) detections.push(d("deed_of_sale", { sellerName: "LIM, MARIA LEONILA", buyerName: "Manila Auto Display" }));
  const buyer = /deed-buyer-([^.]+)/.exec(filename);
  if (buyer) detections.push(d("deed_of_sale", { sellerName: "LIM, MARIA LEONILA", buyerName: buyer[1].replace(/_/g, " "), notarized: n.includes("unnotarized") ? false : n.includes("notarized") ? true : null }));
  const ar = /(^|[^a-z])ar-([^.]+)/.exec(n);
  if (ar) detections.push(d("acknowledgement_receipt", { buyerName: filename.slice(filename.toLowerCase().indexOf("ar-") + 3).replace(/\.[^.]+$/, "").replace(/_/g, " "), documentNumber: "2516", amount: 50000, documentDate: "2026-11-20" }));
  if (n.includes("promissory")) detections.push(d("promissory_note"));
  if (n.includes("chattel") || n.includes("rcm")) detections.push(d("chattel_cancellation"));
  if (n.includes("secretary-cert")) detections.push(d("secretary_certificate", { secretaryName: "Ana Reyes", representativeName: "Pedro Santos" }));
  if (n.includes("board")) detections.push(d("board_resolution"));
  if (n.includes("stencil")) detections.push(d("stencil", { chassisNo: "PAEA13RJRRA001156" }));
  if (n.includes("blurry")) return { legible: false, rotation: 0, detections: [], notes: null };
  return { legible: true, rotation: 0, detections: detections.length ? detections : [{ type: "other", confidence: 0.9 }], notes: null };
}
