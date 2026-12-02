// The photo check at upload (Docs/OCR_READER_DESIGN.md): is the photo blurry, dark, faint, glaring or too small to read? It only warns: the
// uploader retakes it or uploads it as it is (the paper itself may be faded). Pure code on a grayscale picture; the browser part is
// src/app/(app)/documents/photo-check-browser.ts. The limits come from the 2026-12-02 test and are tuned at the accuracy gate.

export interface Gray { width: number; height: number; data: Uint8ClampedArray }
export interface PhotoMeasures { blur: number; light: number; contrast: number; glare: number; shortSide: number }
export type PhotoProblem = "blurry" | "dark" | "faded" | "glare" | "small";

export const PHOTO_PROBLEM_TEXT: Record<PhotoProblem, string> = {
  blurry: "This photo is blurry.",
  dark: "This photo is too dark.",
  faded: "The writing is faint: hard to tell from the paper.",
  glare: "There is a glare on the paper.",
  small: "This photo is too small.",
};

export const LIMITS = { blurMin: 120, darkMax: 70, contrastMin: 90, glareMax: 0.08, sideMin: 900 };

/** `originalShortSide`: the photo's shortest side before it was scaled down for measuring. */
export function measurePhoto(g: Gray, originalShortSide: number): PhotoMeasures {
  const { width: w, height: h, data } = g;
  const hist = new Array<number>(256).fill(0);
  let sum = 0;
  for (const v of data) { hist[v]++; sum += v; }
  const n = data.length;
  const at = (share: number) => { let seen = 0; for (let v = 0; v < 256; v++) { seen += hist[v]; if (seen >= share * n) return v; } return 255; };
  const lo = at(0.01), hi = at(0.99);
  let bright = 0;
  for (let v = 252; v < 256; v++) bright += hist[v];
  // blur on a contrast-stretched copy, so a dark photo is not also called blurry: the variance of the 4-neighbour Laplacian
  let minV = 255, maxV = 0;
  for (const v of data) { if (v < minV) minV = v; if (v > maxV) maxV = v; }
  const scale = maxV > minV ? 255 / (maxV - minV) : 0;
  const px = (x: number, y: number) => (data[y * w + x] - minV) * scale;
  let s = 0, s2 = 0, m = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const lap = px(x - 1, y) + px(x + 1, y) + px(x, y - 1) + px(x, y + 1) - 4 * px(x, y);
    s += lap; s2 += lap * lap; m++;
  }
  const blur = m ? s2 / m - (s / m) ** 2 : 0;
  return { blur, light: n ? sum / n : 0, contrast: hi - lo, glare: n ? bright / n : 0, shortSide: originalShortSide };
}

export function photoProblems(m: PhotoMeasures): PhotoProblem[] {
  const out: PhotoProblem[] = [];
  if (m.blur < LIMITS.blurMin) out.push("blurry");
  if (m.light < LIMITS.darkMax) out.push("dark");
  if (m.contrast < LIMITS.contrastMin) out.push("faded");
  if (m.glare > LIMITS.glareMax) out.push("glare");
  if (m.shortSide < LIMITS.sideMin) out.push("small");
  return out;
}
