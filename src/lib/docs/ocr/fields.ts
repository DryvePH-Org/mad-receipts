import { checkBody, checkChassis, checkFuel, formatPlate, isStandardPlate } from "@/lib/cars/standards";

// The car details of an OR and a CR: which boxes each paper has, which must be filled before a person can confirm, their names on screen,
// and the format each must have (Docs/OCR_READER_DESIGN.md). The keys are Detection's, so a confirmed reading is an ordinary Detection.

export type OrcrKind = "or" | "cr";
export type OrcrField =
  | "documentNumber" | "fileNo" | "plate" | "make" | "series" | "yearModel" | "bodyType" | "fuel" | "chassisNo" | "motorNo"
  | "ownerName" | "lender" | "color" | "vehicleType" | "documentDate" | "validUntil";

export const CR_FIELDS: OrcrField[] = ["documentNumber", "fileNo", "plate", "make", "series", "yearModel", "bodyType", "fuel", "chassisNo", "motorNo", "ownerName", "lender"];
export const OR_FIELDS: OrcrField[] = ["documentNumber", "documentDate", "plate", "fileNo", "color", "yearModel", "fuel", "vehicleType", "ownerName", "validUntil"];
export const FIELDS_OF: Record<OrcrKind, OrcrField[]> = { cr: CR_FIELDS, or: OR_FIELDS };
/** What must be filled to confirm. The CR's plate may be blank (it is on many CRs); the other boxes may stay empty. */
export const REQUIRED: Record<OrcrKind, OrcrField[]> = {
  cr: ["make", "series", "yearModel", "chassisNo", "motorNo", "ownerName"],
  or: ["plate", "color", "yearModel", "ownerName", "validUntil"],
};

export const FIELD_LABEL: Record<OrcrField, string> = {
  documentNumber: "Number", fileNo: "MV file number", plate: "Plate", make: "Make", series: "Series", yearModel: "Year model", bodyType: "Body type",
  fuel: "Fuel", chassisNo: "Chassis number", motorNo: "Engine / motor number", ownerName: "Registered owner", lender: "Encumbered to", color: "Colour",
  vehicleType: "Vehicle type", documentDate: "Date", validUntil: "Valid until",
};
/** The name of a box on screen: the number box is "CR number" or "OR number". */
export const orcrLabel = (kind: OrcrKind, field: OrcrField): string => (field === "documentNumber" ? `${kind.toUpperCase()} number` : FIELD_LABEL[field]);

type Check = { ok: true; value: string } | { ok: false; reason: string };
const words = (v: string) => v.toUpperCase().replace(/\s+/g, " ").trim();
const fromChecked = (r: { ok: true; value: string | null } | { ok: false; error: string }, fallback: string): Check => (r.ok ? { ok: true, value: r.value ?? fallback } : { ok: false, reason: r.error });

/** A value in the form Gold Aces keeps it, or why it does not fit. A person can still confirm a value that does not fit, as printed. */
export function checkOrcrValue(field: OrcrField, raw: string): Check {
  const v = words(raw);
  if (!v) return { ok: false, reason: "Empty." };
  switch (field) {
    case "plate": {
      const p = formatPlate(v);
      return isStandardPlate(p) ? { ok: true, value: p } : { ok: false, reason: "A plate is written like NKF4771, ABC123 or AB1234." };
    }
    case "yearModel": {
      const d = v.replace(/\D/g, "");
      return /^(19|20)\d\d$/.test(d) ? { ok: true, value: d } : { ok: false, reason: "A year model has four digits, like 2017." };
    }
    case "bodyType": return fromChecked(checkBody(v), v);
    case "fuel": return fromChecked(checkFuel(v), v);
    case "chassisNo": return fromChecked(checkChassis(v), v);
    case "motorNo": return /^[A-Z0-9-]{5,20}$/.test(v.replace(/\s+/g, "")) ? { ok: true, value: v.replace(/\s+/g, "") } : { ok: false, reason: "An engine number is 5 to 20 letters and digits." };
    case "documentNumber": case "fileNo": {
      const n = v.replace(/\s+/g, "").replace(/\.$/, "");
      return /^\d[\d-]{4,24}$/.test(n) ? { ok: true, value: n } : { ok: false, reason: "Only digits and dashes." };
    }
    case "documentDate": case "validUntil":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? { ok: true, value: v } : { ok: false, reason: "A date like 2027-05-01." };
    default: // names, make, series, colour, vehicle type
      return /[A-Z]/.test(v) && v.length <= 80 ? { ok: true, value: v } : { ok: false, reason: "Letters, 80 at most." };
  }
}

/** The OR or CR a photo is (from what the uploader said, or the transfer paper's tag), or null: only those are read and checked. */
export function kindOfFile(f: { archive: string | null; archive_tag: string | null; doc_types: string[]; doc_types_source: string }): OrcrKind | null {
  if (f.archive === "transfer") return f.archive_tag === "OR" ? "or" : f.archive_tag === "CR" ? "cr" : null;
  if (f.archive || f.doc_types_source !== "manual" || f.doc_types.length !== 1) return null;
  return f.doc_types[0] === "official_receipt" ? "or" : f.doc_types[0] === "certificate_of_registration" ? "cr" : null;
}
