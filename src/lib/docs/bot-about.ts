import { cleanDetails, EMPTY_DETAILS, type UnitDetails } from "./details";

// The About the car form (Save the details). The stored answers are yes/no, ev/phev, a number 1–30, or free text.
// A blank part is the same as leaving the box out: it is not a clear. An unknown word is refused, not stored as "not answered".

export const ABOUT_FIELDS = [
  "spare_key", "casa_maintained", "casa_when", "casa_where", "battery_when", "bought_from",
  "owner_no", "ev_type", "wall_charger", "portable_charger", "key_card", "charging_card", "note",
] as const;
export type AboutField = (typeof ABOUT_FIELDS)[number];

const YN_FIELDS = ["spare_key", "casa_maintained", "wall_charger", "portable_charger", "key_card", "charging_card"] as const;
const TEXT_MAX: Partial<Record<AboutField, number>> = { casa_when: 60, casa_where: 100, battery_when: 60, bought_from: 120, note: 300 };
const CHARGER_FIELDS = ["wall_charger", "portable_charger", "key_card", "charging_card"] as const;

/** What the bot sent, in the form's own words (yes/no, ev/phev/no, text). */
export interface AboutPatch {
  spareKey?: "yes" | "no";
  casaMaintained?: "yes" | "no";
  casaWhen?: string;
  casaWhere?: string;
  batteryWhen?: string;
  boughtFrom?: string;
  ownerNo?: string;
  /** "no" is the form's Electric car? = No. */
  evType?: "ev" | "phev" | "no";
  wallCharger?: "yes" | "no";
  portableCharger?: "yes" | "no";
  keyCard?: "yes" | "no";
  chargingCard?: "yes" | "no";
  note?: string;
}

const PATCH_KEY: Record<AboutField, keyof AboutPatch> = {
  spare_key: "spareKey", casa_maintained: "casaMaintained", casa_when: "casaWhen", casa_where: "casaWhere", battery_when: "batteryWhen",
  bought_from: "boughtFrom", owner_no: "ownerNo", ev_type: "evType", wall_charger: "wallCharger", portable_charger: "portableCharger",
  key_card: "keyCard", charging_card: "chargingCard", note: "note",
};

const yn = (raw: string): "yes" | "no" | null => {
  const k = raw.trim().toLowerCase();
  if (k === "yes" || k === "y") return "yes";
  if (k === "no" || k === "n") return "no";
  return null;
};

/** The form's Electric car? list: No, EV, PH EV (values "", ev, phev). */
const ev = (raw: string): "ev" | "phev" | "no" | null => {
  const k = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (k === "no") return "no";
  if (k === "ev") return "ev";
  if (k === "ph ev" || k === "phev") return "phev";
  return null;
};

const owner = (raw: string): string | null => {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 1 && n <= 30 ? String(n) : null;
};

/**
 * The About the car parts that were sent. A missing or blank part is left out (it does not clear the box).
 * A value the form would not offer is an error naming that field.
 */
export function parseAboutFields(raw: Record<string, string | undefined>): { ok: true; patch: AboutPatch; written: AboutField[] } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const patch: AboutPatch = {};
  const written: AboutField[] = [];
  for (const name of ABOUT_FIELDS) {
    const value = raw[name]?.trim() ?? "";
    if (!value) continue;
    if ((YN_FIELDS as readonly string[]).includes(name)) {
      const v = yn(value);
      if (!v) errors[name] = `${name} must be yes or no.`;
      else (patch as Record<string, string>)[PATCH_KEY[name]] = v;
    } else if (name === "ev_type") {
      const v = ev(value);
      if (!v) errors[name] = "ev_type must be No, EV or PH EV.";
      else patch.evType = v;
    } else if (name === "owner_no") {
      const v = owner(value);
      if (!v) errors[name] = "owner_no must be a whole number from 1 to 30 (1 is the first owner).";
      else patch.ownerNo = v;
    } else {
      const max = TEXT_MAX[name] ?? 120;
      if (value.length > max) errors[name] = `${name} is too long (${max} characters at most).`;
      else (patch as Record<string, string>)[PATCH_KEY[name]] = value;
    }
    if (!errors[name]) written.push(name);
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, patch, written };
}

/** Wall charger, portable charger, key card and charging card exist only for an EV or PH EV, the same as the form. */
export function aboutChargerErrors(patch: AboutPatch, current: "ev" | "phev" | ""): Record<string, string> {
  const effective = patch.evType === "ev" || patch.evType === "phev" ? patch.evType : patch.evType === "no" ? "" : current;
  if (effective) return {};
  const errors: Record<string, string> = {};
  for (const name of CHARGER_FIELDS) if (patch[PATCH_KEY[name]]) errors[name] = `${name} applies only to an EV or PH EV.`;
  return errors;
}

/**
 * The form's answers after this request: what is already saved, with only the sent boxes replaced.
 * Passed to saveDetails, which writes every box, so an omitted box must already be the saved answer or it would be cleared.
 */
export function mergeAbout(existing: UnitDetails, patch: AboutPatch): UnitDetails {
  const evType = patch.evType === undefined ? existing.evType : patch.evType === "no" ? "" : patch.evType;
  return cleanDetails({
    ...existing,
    spareKey: patch.spareKey ?? existing.spareKey,
    casaMaintained: patch.casaMaintained ?? existing.casaMaintained,
    casaWhen: patch.casaWhen ?? existing.casaWhen,
    casaWhere: patch.casaWhere ?? existing.casaWhere,
    batteryWhen: patch.batteryWhen ?? existing.batteryWhen,
    boughtFrom: patch.boughtFrom ?? existing.boughtFrom,
    ownerNo: patch.ownerNo ?? existing.ownerNo,
    evType,
    isEv: evType !== "",
    wallCharger: patch.wallCharger ?? existing.wallCharger,
    portableCharger: patch.portableCharger ?? existing.portableCharger,
    keyCard: patch.keyCard ?? existing.keyCard,
    chargingCard: patch.chargingCard ?? existing.chargingCard,
    note: patch.note ?? existing.note,
  });
}

export { EMPTY_DETAILS };
