import type { OcrLine } from "./client";

// Finding a value by its label on a printed form (the rule tried on 2026-12-02): the rest of the label's own line, else the nearest line on the
// same row to its right, else the nearest line just below it. A line that is itself a label is never a value.

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasWord = (text: string, w: string) => new RegExp(`(^|[^A-Z0-9])${escape(w)}($|[^A-Z0-9])`).test(text.toUpperCase());
/** A line read with less confidence than this is a smudge, a seal or a signature, never a value (a seal on the 2026-12-02 CR read "TV" at 0.48). */
const NOISE = 0.6;

export const isLabel = (text: string, labelWords: string[]) => labelWords.some((w) => hasWord(text, w));

export function valueNear(lines: OcrLine[], labels: string[], fits: (v: string) => boolean, labelWords: string[]): { value: string; score: number } | null {
  for (const lab of lines) {
    const up = lab.text.toUpperCase();
    const hit = labels.find((l) => hasWord(up, l));
    if (!hit) continue;
    const rest = lab.text.slice(up.indexOf(hit) + hit.length).replace(/^[\s:.\-]+/, "").trim();
    if (rest && !isLabel(rest, labelWords) && fits(rest)) return { value: rest, score: lab.score };
    const h = lab.y1 - lab.y0, cy = (lab.y0 + lab.y1) / 2;
    const others = lines.filter((b) => b !== lab && b.score >= NOISE && !isLabel(b.text, labelWords));
    const dist = (b: OcrLine) => (b.x0 - lab.x0) ** 2 + (b.y0 - lab.y0) ** 2;
    const right = others.filter((b) => Math.abs((b.y0 + b.y1) / 2 - cy) < h && b.x0 > lab.x0).sort((a, b) => dist(a) - dist(b));
    const below = others.filter((b) => {
      const by = (b.y0 + b.y1) / 2; // by its middle: the boxes are drawn wider than the text and overlap the label
      return by > lab.y1 - h * 0.5 && by < lab.y1 + h * 3 && b.x1 > lab.x0 - h * 2 && b.x0 < lab.x1 + h * 8;
    }).sort((a, b) => dist(a) - dist(b));
    for (const b of [...right, ...below]) if (fits(b.text.trim())) return { value: b.text.trim(), score: b.score };
  }
  return null;
}
