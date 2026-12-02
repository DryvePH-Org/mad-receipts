"use client";

import { measurePhoto, photoProblems, type Gray, type PhotoProblem } from "@/lib/docs/photo-check";

const WIDTH = 1200; // the photo is measured on a copy this wide, as in the 2026-12-02 test

/** The photo check, in the browser: nothing is sent anywhere. A file it cannot draw (a PDF, a broken picture) passes: it is not a photo to judge. */
export async function checkPhoto(file: File): Promise<PhotoProblem[]> {
  if (!file.type.startsWith("image/")) return [];
  try {
    const bitmap = await createImageBitmap(file);
    const w = WIDTH, h = Math.max(1, Math.round((bitmap.height * WIDTH) / bitmap.width));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return [];
    ctx.drawImage(bitmap, 0, 0, w, h);
    const shortSide = Math.min(bitmap.width, bitmap.height);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const gray: Gray = { width: w, height: h, data: new Uint8ClampedArray(w * h) };
    for (let i = 0, j = 0; i < rgba.length; i += 4, j++) gray.data[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    return photoProblems(measurePhoto(gray, shortSide));
  } catch {
    return [];
  }
}
