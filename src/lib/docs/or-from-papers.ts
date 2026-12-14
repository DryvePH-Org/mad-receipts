import { addDays } from "@/lib/dates";
import { normalizePlate } from "@/lib/rules/plate";
import type { Detection } from "./types";

// The car's OR expiry from its scanned papers. The scanner reads "valid until" on every official receipt; when a registration OR prints none,
// the date is worked out from the date it was paid and the plate (the LTO renewal schedule). The latest one is the car's OR date.

/** Where the date came from: printed on the OR, or worked out from the plate's renewal schedule. Also the source written in the car's history. */
export type OrHow = "scanner" | "plate schedule";
export const OR_SOURCES: readonly string[] = ["scanner", "plate schedule"] satisfies OrHow[];

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/**
 * The LTO renewal deadline of a plate in a year: the last digit is the month (1 January ... 9 September, 0 October), the one before it the week
 * (1-3: by the 7th, 4-6: by the 14th, 7-8: by the 21st, 9 or 0: by the end of the month). null for a plate that is not letters then digits.
 */
export function scheduleDay(plate: string, year: number): string | null {
  const m = /^[A-Z]{2,3}(\d{3,4})$/.exec(normalizePlate(plate));
  if (!m) return null;
  const last = Number(m[1].at(-1)), before = Number(m[1].at(-2));
  const month = last === 0 ? 10 : last;
  const day = before >= 1 && before <= 3 ? 7 : before >= 4 && before <= 6 ? 14 : before === 7 || before === 8 ? 21 : lastDay(year, month);
  return iso(year, month, day);
}

/**
 * The OR's expiry worked out from the day it was paid: the renewal deadline nearest that day (an early or a late payment is for that deadline),
 * one year on; three years on for a car's first registration (`firstRegistration`: the big registration OR, paid in or before its model year). null when the plate has no schedule.
 */
export function expiryFromSchedule(plate: string, paidOn: string, modelYear: number | null, firstRegistration = true): string | null {
  const y = Number(paidOn.slice(0, 4));
  const days = (d: string) => Math.abs(Date.parse(d) - Date.parse(paidOn));
  const near = [y - 1, y, y + 1].map((yy) => scheduleDay(plate, yy)).filter((d): d is string => !!d).sort((a, b) => days(a) - days(b))[0];
  if (!near) return null;
  const add = firstRegistration && modelYear !== null && y <= modelYear ? 3 : 1;
  const ny = Number(near.slice(0, 4)) + add;
  return scheduleDay(plate, ny);
}

/**
 * The car's OR date from its papers, and how it was found: the latest "valid until" read on its official receipts, or else (a later date only)
 * one worked out from a registration OR's payment date and the plate. A receipt naming another plate, a receipt that is not a registration
 * (a chattel annotation, or_kind unknown) for the schedule, and a date before 2015 or over 4 years ahead are left out.
 */
export function orFromPapers(detections: Pick<Detection, "type" | "plate" | "validUntil" | "documentDate" | "orKind">[], plate: string, today: string, modelYear: number | null = null): { date: string; how: OrHow } | null {
  const latestAllowed = addDays(today, 4 * 366);
  const ok = (d: string | null | undefined): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= "2015-01-01" && d <= latestAllowed;
  const ors = detections.filter((d) => d.type === "official_receipt" && (!d.plate || normalizePlate(d.plate) === plate));
  const printed = ors.map((d) => d.validUntil).filter(ok).sort().at(-1) ?? null;
  const worked = ors
    .filter((d) => !d.validUntil && (d.orKind === "registration" || d.orKind === "last") && ok(d.documentDate))
    .map((d) => expiryFromSchedule(plate, d.documentDate as string, modelYear, d.orKind === "registration")) // a renewal slip is never a first registration
    .filter(ok).sort().at(-1) ?? null;
  if (worked && (!printed || worked > printed)) return { date: worked, how: "plate schedule" };
  return printed ? { date: printed, how: "scanner" } : null;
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
