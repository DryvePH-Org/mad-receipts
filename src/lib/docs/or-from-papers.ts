import { addDays } from "@/lib/dates";
import { normalizePlate } from "@/lib/rules/plate";
import type { Detection } from "./types";

// The car's OR expiry from its scanned papers: the scanner reads "valid until" on every official receipt, and the latest one is the car's OR date.

/** The latest "valid until" read on this car's official receipts, or null. A receipt that names another plate, or a date that cannot be an OR's (before 2015 or over 4 years ahead), is left out. */
export function orFromPapers(detections: Pick<Detection, "type" | "plate" | "validUntil">[], plate: string, today: string): string | null {
  const latestAllowed = addDays(today, 4 * 366);
  const dates = detections
    .filter((d) => d.type === "official_receipt" && d.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(d.validUntil))
    .filter((d) => !d.plate || normalizePlate(d.plate) === plate)
    .map((d) => d.validUntil as string)
    .filter((d) => d >= "2015-01-01" && d <= latestAllowed);
  return dates.length ? dates.sort().at(-1)! : null;
}

/**
 * What to write as the car's OR expiry, or null to leave it. The papers fill an empty date and move it forward (a renewal);
 * they never move back a date a person typed. They move back only a date the scanner itself wrote, when a person corrected the reading.
 */
export function nextOrExpiry(saved: string | null, fromPapers: string | null, savedByScanner: boolean): string | null {
  if (!fromPapers) return null;
  const current = saved ? saved.slice(0, 10) : null;
  if (!current || fromPapers > current) return fromPapers;
  if (fromPapers < current && savedByScanner) return fromPapers;
  return null;
}
