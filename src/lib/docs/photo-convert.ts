import "server-only";
import sharp, { type Sharp } from "sharp";
import decodeHeic from "heic-decode";

// DocsBot's photos as the Add Documents page would send them: a JPEG, upright, the longest side at most 2400 px (the page does the same in the
// browser before it uploads). iPhone HEIC photos are decoded here, because the page's in-browser converter cannot run on the server and Google's
// preview of a HEIC file may not be ready when the scan starts.

export type ImageKind = "jpeg" | "png" | "webp" | "heic";

const LONGEST = 2400;
const QUALITY = 82;

/** A photo of any kind DocsBot may send, as the JPEG that is filed. Throws when the bytes cannot be opened as a picture. */
export async function photoToJpeg(bytes: Uint8Array, kind: ImageKind): Promise<Uint8Array> {
  let image: Sharp;
  if (kind === "heic") {
    const { width, height, data } = await decodeHeic({ buffer: bytes }); // libheif turns the picture upright itself
    image = sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } });
  } else {
    image = sharp(bytes, { limitInputPixels: 100_000_000 }).rotate(); // upright from the camera's EXIF orientation
  }
  const out = await image.resize({ width: LONGEST, height: LONGEST, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: QUALITY, mozjpeg: true }).toBuffer();
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/**
 * A photo from a car page that the browser could not convert (an iPhone HEIC its converter cannot read): the JPEG that is filed. Any other file comes
 * back as it is. Throws when the HEIC cannot be opened.
 */
export async function heicUploadToJpeg(file: File): Promise<File> {
  if (!/^image\/hei[cf]$/i.test(file.type) && !/\.hei[cf]$/i.test(file.name)) return file;
  const jpeg = await photoToJpeg(new Uint8Array(await file.arrayBuffer()), "heic");
  return new File([jpeg as Uint8Array<ArrayBuffer>], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
}
