import { CHOOSABLE, DOC_LABELS, type DocType } from "./types";
import { TRANSFER_PAPERS, TRANSFER_TAGS } from "./transfer-papers";
import type { OrcrKind } from "./ocr/fields";

// What an uploader can say a paper is, on each upload screen (Docs/OCR_READER_DESIGN.md): exactly the paper, so nothing has to read it to
// know (whose ID, which deed). Only the OR and CR are read, by OCR, and checked by a person. Pure; the routes check picks against these lists.

export type Screen = "in" | "out" | "transfer";
export interface Pick { value: string; label: string }

const SOLD_PAPERS: DocType[] = ["buyer_id", "deed_to_buyer", "acknowledgement_receipt"];
const transferLabel = new Map<string, string>(TRANSFER_PAPERS.map((p) => [p.key, p.long]));

export function picksFor(screen: Screen): Pick[] {
  if (screen === "transfer") return TRANSFER_TAGS.map((t) => ({ value: t, label: transferLabel.get(t) ?? "Other paper" }));
  const list: DocType[] = screen === "out" ? [...SOLD_PAPERS, "other"] : CHOOSABLE.filter((t) => !SOLD_PAPERS.includes(t));
  return list.map((t) => ({ value: t, label: t === "other" ? "Other paper" : DOC_LABELS[t] }));
}

export const isPick = (screen: Screen, value: unknown): value is string => typeof value === "string" && picksFor(screen).some((p) => p.value === value);

/** "or" or "cr" when the pick is an OR or a CR: it is then read by OCR and checked. */
export function isOrcrPick(screen: Screen, value: string): OrcrKind | null {
  if (screen === "transfer") return value === "OR" ? "or" : value === "CR" ? "cr" : null;
  return value === "official_receipt" ? "or" : value === "certificate_of_registration" ? "cr" : null;
}

/** A photo waiting at upload: what the uploader said, and what the photo check found. */
export interface Choice { pick?: string; copy?: "original" | "photocopy"; problems?: string[]; asIs?: boolean }

/** Ready to send: the uploader said what it is, ticked Original or Photocopy for an OR or CR, and the photo passed the check (or goes as it is). */
export const readyToSend = (c: Choice, screen: Screen): boolean =>
  !!c.pick && (!isOrcrPick(screen, c.pick) || !!c.copy) && (!c.problems?.length || !!c.asIs);

/** Kept with a photo uploaded although the check warned, so whoever checks it knows. */
export const photoNoteOf = (c: Choice): string | null => (c.asIs && c.problems?.length ? `Uploaded as it is: ${c.problems.join(", ")}` : null);
