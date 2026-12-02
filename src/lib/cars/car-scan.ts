import { z } from "zod";
import { OcrUnavailable, readLines, type OcrLine } from "@/lib/docs/ocr/client";
import { readOrcr } from "@/lib/docs/ocr/orcr";
import { type ScanKey } from "@/lib/cars/scan-keys";
import { checkBody, checkFuel, checkMileage, checkWords, checkYear, formatPlate, isStandardPlate } from "@/lib/cars/standards";

/** Boxes the staff are told about when the photo did not give them. The others are only filled when the paper has them. */
const EXPECTED: ScanKey[] = ["plate", "make", "model_variant", "year_model", "color"];

const Reply = z.object({
  legible: z.boolean().default(true),
  plate: z.string().nullish(), make_brand: z.string().nullish(), series: z.string().nullish(), year_model: z.union([z.string(), z.number()]).nullish(),
  color: z.string().nullish(), body_type: z.string().nullish(), fuel: z.string().nullish(), odometer: z.union([z.string(), z.number()]).nullish(),
  owner_name: z.string().nullish(), encumbered_to: z.string().nullish(),
});
export type ScanReply = z.infer<typeof Reply>;

export interface CarScan { values: Partial<Record<ScanKey, string>>; unread: ScanKey[] }

const caps = (s: string) => s.trim().replace(/\s+/g, " ").toUpperCase();

/** A reading turned into the values for the form's boxes, each one through the same standard as typing it (a value that does not fit is left out). */
export function scanToForm(r: ScanReply): CarScan {
  const values: Partial<Record<ScanKey, string>> = {};
  const plate = formatPlate(r.plate);
  if (isStandardPlate(plate)) values.plate = plate;
  const put = (k: ScanKey, raw: unknown, ok: boolean, text: string) => { if (ok && String(raw ?? "").trim()) values[k] = text; };
  put("make", r.make_brand, checkWords("brand", 40)(r.make_brand ?? "").ok, caps(r.make_brand ?? ""));
  put("model_variant", r.series, checkWords("make", 80)(r.series ?? "").ok, caps(r.series ?? ""));
  const year = String(r.year_model ?? "").replace(/\D/g, "");
  put("year_model", year, checkYear(year).ok, year);
  put("color", r.color, checkWords("color", 40)(r.color ?? "").ok, caps(r.color ?? ""));
  const body = checkBody(r.body_type ?? "");
  if (body.ok && body.value) values.body_type = body.value;
  const fuel = checkFuel(r.fuel ?? "");
  if (fuel.ok && fuel.value) values.fuel = fuel.value;
  const km = String(r.odometer ?? "").replace(/[^\d]/g, "");
  if (Number(km) >= 1000 && checkMileage(km).ok) values.mileage = km;
  if (r.owner_name?.trim()) values.reg_owner_name = caps(r.owner_name);
  const bank = r.encumbered_to?.trim();
  if (bank && !/^(none|n\/a|-+)$/i.test(bank)) values.encumbrance = caps(bank);
  return { values, unread: EXPECTED.filter((k) => !values[k]) };
}

export class CarScanError extends Error {}

/** What an OR or CR photo says about the car, from the OCR lines (the same reader as the OR/CR check). Null: not an OR or CR the reader knows. */
export function replyOfLines(lines: OcrLine[]): ScanReply | null {
  const cr = readOrcr("cr", lines), or = readOrcr("or", lines);
  if (cr.layout === "unknown" && or.layout === "unknown") return null;
  const v = { ...or.values, ...cr.values }; // the CR's details win; the OR adds the colour
  return {
    legible: true, plate: v.plate ?? null, make_brand: v.make ?? null, series: v.series ?? null, year_model: v.yearModel ?? null, color: v.color ?? null,
    body_type: v.bodyType ?? null, fuel: v.fuel ?? null, odometer: null, owner_name: v.ownerName ?? null, encumbered_to: v.lender ?? null,
  };
}

/**
 * Reads one photo of the OR or CR with the OCR service (no AI) and returns what it says about the car. Nothing is saved anywhere: not the
 * photo, not the reading; the person checks the boxes before saving the car. An MV Inquiry screen is not read yet: they type.
 */
export async function scanCarPhoto(image: { base64: string; mime: string }, lines: (image: { base64: string; mime: string }) => Promise<OcrLine[]> = (img) => readLines(img)): Promise<CarScan> {
  let got: OcrLine[];
  try { got = await lines(image); } catch (err) {
    if (err instanceof OcrUnavailable) throw new CarScanError("The photo reader is off just now. Type the details.");
    throw err;
  }
  const reply = replyOfLines(got);
  if (!reply) throw new CarScanError("This photo is not an OR or CR the reader knows. Take it straight on with the whole paper in view, or type the details.");
  return scanToForm(reply);
}

/** A stand-in for local development and the browser tests (DOCS_FAKE_READER=1): decides from the file name. */
export function fakeScan(filename: string): ScanReply {
  if (/blurry/i.test(filename)) return { legible: false };
  return {
    legible: true, plate: "NBD2426", make_brand: "NISSAN", series: "TERRA 2.5L EL M", year_model: "2019", color: "FIERY RED", body_type: "SUV", fuel: "DIESEL",
    odometer: "0 km", owner_name: null, encumbered_to: "PHILIPPNE BUSINESS BANK",
  };
}
