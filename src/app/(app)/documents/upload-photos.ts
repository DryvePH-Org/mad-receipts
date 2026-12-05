"use client";

/**
 * What the "choose files" box accepts. These are named types on purpose: with the general "image/*" a phone (Android) opens the camera straight away,
 * with the named ones it opens the gallery and the files, where many photos can be picked at once. The camera has its own button.
 */
export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif";
/** The same, plus PDF scans (deeds and CRs often arrive scanned to PDF). */
export const PAPER_ACCEPT = `${IMAGE_ACCEPT},application/pdf,.pdf`;

export const isHeic = (f: File) => /^image\/hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name);

const asJpeg = (blob: Blob, name: string) => new File([blob], name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });

/**
 * An iPhone photo (HEIC) as JPEG, or null when this browser cannot open it. heic2any first; it cannot read many newer iPhone photos, so then the
 * browser's own decoder (Safari opens HEIC itself). When both fail the photo is sent as it is and the server converts it.
 */
export async function toJpeg(photo: File): Promise<File | null> {
  try {
    const { default: heic2any } = await import("heic2any");
    const out = await heic2any({ blob: photo, toType: "image/jpeg", quality: 0.85 });
    return asJpeg(Array.isArray(out) ? out[0] : out, photo.name);
  } catch { /* try the browser's own decoder */ }
  try {
    const bitmap = await createImageBitmap(photo);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.85));
    return blob ? asJpeg(blob, photo.name) : null;
  } catch {
    return null;
  }
}
/** A photo ready to send: an iPhone photo (HEIC) becomes JPEG first, then it is made smaller in the browser. A PDF is sent as it is, and so is a HEIC the browser cannot open (the server converts it). */
export async function prepareImage(original: File): Promise<File> {
  if (original.type === "application/pdf") return original;
  const heic = isHeic(original);
  if (!heic && !original.type.startsWith("image/")) throw new Error("Send a photo (JPEG, PNG or HEIC) or a PDF scan.");
  const photo = heic ? await toJpeg(original) : original;
  if (!photo) return new File([original], original.name.replace(/\.[^.]+$/, "") + ".heic", { type: "image/heic" }); // the type is set: some browsers leave a HEIC's type empty
  const { default: imageCompression } = await import("browser-image-compression"); // loaded on the first upload, not with every car page
  return imageCompression(photo, { maxWidthOrHeight: 2400, initialQuality: 0.85, maxSizeMB: 3, fileType: "image/jpeg", useWebWorker: true });
}
