import { describe, expect, it } from "vitest";
import { measurePhoto, photoProblems, type Gray } from "@/lib/docs/photo-check";

// Made-up pages, 300x200, one byte per pixel: dark "text" stripes on white paper.
const W = 300, H = 200;
const page = (pixel: (x: number, y: number) => number): Gray => {
  const data = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = pixel(x, y);
  return { width: W, height: H, data };
};
const text = (x: number, y: number) => ((y % 20 < 6 && x % 9 < 5) ? 20 : 240); // rows of small dark marks
const sharp = page(text);
const blurred = (() => { // a wide box blur: the marks melt into the paper
  const r = 10, out = page(() => 0); // wider than the marks' spacing, as an out-of-focus phone photo
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0, n = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) { sum += sharp.data[yy * W + xx]; n++; } }
    out.data[y * W + x] = sum / n;
  }
  return out;
})();
const BIG = 1500;

describe("the photo check", () => {
  it("passes a sharp page", () => {
    expect(photoProblems(measurePhoto(sharp, BIG))).toEqual([]);
  });
  it("finds a blurry page", () => {
    expect(photoProblems(measurePhoto(blurred, BIG))).toContain("blurry");
  });
  it("finds a dark page, without calling it blurry", () => {
    const dark = page((x, y) => text(x, y) * 0.2);
    const problems = photoProblems(measurePhoto(dark, BIG));
    expect(problems).toContain("dark");
    expect(problems).not.toContain("blurry");
  });
  it("finds a faded page", () => {
    expect(photoProblems(measurePhoto(page((x, y) => (text(x, y) === 20 ? 190 : 230)), BIG))).toContain("faded");
  });
  it("finds glare", () => {
    const glare = page((x, y) => (x < 70 ? 255 : text(x, y)));
    expect(photoProblems(measurePhoto(glare, BIG))).toContain("glare");
  });
  it("finds a small photo", () => {
    expect(photoProblems(measurePhoto(sharp, 600))).toContain("small");
  });
});
