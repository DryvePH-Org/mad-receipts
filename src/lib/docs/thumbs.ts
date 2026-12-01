import "server-only";
import sharp from "sharp";
import { createAdminClient } from "@/lib/supabase/admin";
import { cachedPreview, type Preview } from "./preview-cache";

// The small pictures in a car's lists (28 to 56 px on screen). Each is made once from the Drive picture and kept in the `doc-thumbs` bucket (migration 89),
// so after a deploy the page reads them from the database's storage instead of asking Google again for every photo.

const BUCKET = "doc-thumbs";
const SIZE = 240;
const pathOf = (driveFileId: string) => `${driveFileId.replace(/[^\w-]/g, "_")}.jpg`;

export async function thumbnail(driveFileId: string, full: () => Promise<Preview>): Promise<Preview> {
  return cachedPreview(`${driveFileId}:thumb`, async () => {
    const keep = process.env.DOCS_MOCK !== "1"; // the stand-in Drive of the browser tests keeps nothing
    const storage = createAdminClient().storage.from(BUCKET);
    const kept = keep ? await storage.download(pathOf(driveFileId)).catch(() => null) : null;
    if (kept?.data) return { bytes: Buffer.from(await kept.data.arrayBuffer()), mime: "image/jpeg" };
    const big = await full();
    const bytes = await sharp(big.bytes, { limitInputPixels: 100_000_000 }).resize(SIZE, SIZE, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer().catch(() => null);
    if (!bytes) return big; // a picture sharp cannot read is shown as it is
    // kept for next time; a missing bucket (migration 89 not applied yet) only means it is made again next time
    if (keep) await storage.upload(pathOf(driveFileId), bytes, { contentType: "image/jpeg", upsert: true }).catch(() => undefined);
    return { bytes, mime: "image/jpeg" };
  });
}
