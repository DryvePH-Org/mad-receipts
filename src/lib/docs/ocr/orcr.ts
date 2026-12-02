import type { OcrLine } from "./client";
import { checkOrcrValue, type OrcrField, type OrcrKind } from "./fields";
import { valueNear } from "./labels";

// The car details of an OR or CR, found in the OCR lines by their printed labels. One description per known layout; a layout this does not
// know gives no values, and the person types them (Docs/OCR_READER_DESIGN.md). A person checks every value before it counts, so this fills
// what it can and marks what it is unsure of: a value read with confidence below 0.90, or one that does not fit its format.

export type OrcrLayout = "cr_old" | "or_ltms" | "unknown";
export interface OrcrReading { layout: OrcrLayout; values: Partial<Record<OrcrField, string>>; unsure: OrcrField[] }

const SURE = 0.9;
// rough shapes, only to choose the line that holds a value; the real check is checkOrcrValue
const numberish = (v: string) => /^\d[\d\s.-]{4,}$/.test(v);
const plateish = (v: string) => { const s = v.replace(/[\s-]/g, ""); return /^[A-Z0-9]{5,8}$/i.test(s) && /[A-Z]/i.test(s) && /\d/.test(s); };
const codeish = (v: string) => { const s = v.replace(/[\s-]/g, ""); return /^[A-Z0-9]{5,22}$/i.test(s) && /[A-Z]/i.test(s) && /\d/.test(s); };
const yearish = (v: string) => /^(19|20)\d\d$/.test(v.trim());
const wordish = (v: string) => /[A-Z]/i.test(v) && !/[()]/.test(v);
const nameish = (v: string) => /^[A-ZÑ][A-ZÑ .,'-]+$/i.test(v.trim());
const dateish = (v: string) => /\b\d{1,2}\/\d{1,2}\/\d{4}\b/.test(v);

interface Spec { labels: string[]; fits: (v: string) => boolean }
interface Layout { kind: OrcrKind; is: (text: string) => boolean; fields: Partial<Record<OrcrField, Spec>>; labelWords: string[] }

const LAYOUTS: Record<Exclude<OrcrLayout, "unknown">, Layout> = {
  // the CR on LTO Form No. 3, the boxes in a grid (MV FILE NO., PLATE NO., ENGINE NO., CHASSIS NO., ...)
  cr_old: {
    kind: "cr",
    is: (t) => t.includes("CERTIFICATE OF REGISTRATION") && t.includes("CHASSIS"),
    fields: {
      documentNumber: { labels: ["CR"], fits: numberish },
      fileNo: { labels: ["MV FILE NO"], fits: numberish },
      plate: { labels: ["PLATE NO"], fits: plateish },
      motorNo: { labels: ["ENGINE NO", "MOTOR NO"], fits: codeish },
      chassisNo: { labels: ["CHASSIS NO"], fits: codeish },
      make: { labels: ["MAKE"], fits: wordish },
      series: { labels: ["SERIES"], fits: wordish },
      yearModel: { labels: ["YEAR MODEL"], fits: yearish },
      bodyType: { labels: ["BODY TYPE", "BODYTYPE"], fits: wordish },
      fuel: { labels: ["FUEL"], fits: wordish },
      ownerName: { labels: ["COMPLETE OWNERS NAME", "COMPLETE OWNER'S NAME", "OWNERS NAME"], fits: nameish },
      lender: { labels: ["ENCUMBERED TO"], fits: nameish },
    },
    labelWords: ["MV FILE NO", "PLATE NO", "ENGINE NO", "MOTOR NO", "CHASSIS NO", "PISTON DISPLACEMENT", "CYLINDERS", "FUEL", "DENOMINATION", "BODY TYPE", "BODYTYPE", "BODY NO",
      "YEAR MODEL", "MAKE", "SERIES", "GROSS WT", "NET WT", "SHIPPING WT", "NET CAPACITY", "OWNERS NAME", "OWNER'S NAME", "ENCUMBERED TO", "DETAILS", "O.R", "DATE", "AMT",
      "CR", "SIGNATURE", "CERTIFICATE", "REGISTRATION", "FIELD OFFICE"],
  },
  // the LTMS Official Receipt: "OFFICIAL RECEIPT 0760-...", "RECEIVED FROM", then "PAYMENT DETAILS" with Plate No:, File No:, Color:, ...
  or_ltms: {
    kind: "or",
    is: (t) => t.includes("OFFICIAL RECEIPT") && t.includes("PAYMENT DETAILS"),
    fields: {
      documentNumber: { labels: ["OFFICIAL RECEIPT"], fits: numberish },
      documentDate: { labels: ["DATE"], fits: dateish },
      plate: { labels: ["PLATE NO"], fits: plateish },
      fileNo: { labels: ["FILE NO"], fits: numberish },
      vehicleType: { labels: ["VEHICLE TYPE"], fits: wordish },
      fuel: { labels: ["FUEL TYPE"], fits: wordish },
      color: { labels: ["COLOR", "COLOUR"], fits: wordish },
      yearModel: { labels: ["YEAR MODEL"], fits: yearish },
      ownerName: { labels: ["RECEIVED FROM"], fits: nameish },
    },
    labelWords: ["OFFICIAL RECEIPT", "RECEIVED FROM", "ADDRESS", "TIN", "LTO CLIENT ID", "PAYMENT DETAILS", "BREAKDOWN OF PAYMENT", "TRANSACTION NO", "PLATE NO", "FILE NO",
      "CLASSIFICATION", "VEHICLE TYPE", "FUEL TYPE", "AIRCON TYPE", "COLOR", "COLOUR", "YEAR MODEL", "DATE", "FIELD OFFICE", "OFFICE CODE", "TOTAL AMOUNT PAID", "AMOUNT IN WORDS",
      "MODE OF PAYMENT", "LOCATION", "CASHIER", "POS MACHINE", "PHP", "MVUC"],
  },
};

/** MM/DD/YYYY (the LTO's way) as YYYY-MM-DD. */
function isoDate(v: string): string | null {
  const m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(v);
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null;
}

/** The OR's "This payment is valid until 05/2027 ...": the first day of that month, as the AI reader gave it. */
function validUntil(lines: OcrLine[]): { value: string; score: number } | null {
  const i = lines.findIndex((l) => /VALID UNTIL/i.test(l.text));
  if (i < 0) return null;
  const near = lines.slice(i, i + 3);
  const m = /VALID UNTIL\s+(\d{1,2})\/(\d{4})/i.exec(near.map((l) => l.text).join(" "));
  return m ? { value: `${m[2]}-${m[1].padStart(2, "0")}-01`, score: Math.min(...near.slice(0, 2).map((l) => l.score)) } : null;
}

export function readOrcr(kind: OrcrKind, lines: OcrLine[]): OrcrReading {
  const all = lines.map((l) => l.text.toUpperCase()).join(" ");
  const name = (Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[]).find((k) => LAYOUTS[k].kind === kind && LAYOUTS[k].is(all));
  if (!name) return { layout: "unknown", values: {}, unsure: [] };
  const layout = LAYOUTS[name];
  const values: OrcrReading["values"] = {};
  const unsure: OrcrField[] = [];
  const put = (field: OrcrField, found: { value: string; score: number } | null) => {
    if (!found) return;
    const raw = field === "documentDate" ? isoDate(found.value) ?? found.value : found.value;
    const checked = checkOrcrValue(field, raw);
    values[field] = checked.ok ? checked.value : raw.replace(/\s+/g, " ").trim().toUpperCase();
    if (!checked.ok || found.score < SURE) unsure.push(field);
  };
  for (const [field, spec] of Object.entries(layout.fields) as [OrcrField, Spec][]) put(field, valueNear(lines, spec.labels, spec.fits, layout.labelWords));
  if (kind === "or") put("validUntil", validUntil(lines));
  return { layout: name, values, unsure };
}
