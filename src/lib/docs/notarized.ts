import type { Detection } from "./types";

/** Whether a deed of sale is notarized: what the bot read; a closed deed (buyer named and notarized) counts as notarized when nothing else was said. */
export const notarizedOf = (d: Detection): boolean | null => (d.type === "deed_of_sale" ? (d.notarized ?? (d.deedKind === "closed" ? true : null)) : null);

/** The status tag of the deed line on the OUT checklist. Several photos of one deed (its pages): one notarized page is enough. */
export function deedTag(deeds: Detection[]): { label: string; tone: "emerald" | "amber" | "zinc" } {
  const marks = deeds.map(notarizedOf);
  if (marks.includes(true)) return { label: "Notarized", tone: "emerald" };
  if (marks.includes(false)) return { label: "Not notarized", tone: "amber" };
  return { label: "Notarization not clear", tone: "zinc" };
}
