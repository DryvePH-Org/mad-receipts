import { isPick } from "@/lib/docs/picks";
import { afterReading } from "@/lib/docs/workflow";
import type { DocType } from "@/lib/docs/types";
import { loadCar, docsErrorText, uploadPhoto } from "@/lib/docs/service";
import { lookupForSales, salesViewOf } from "@/lib/docs/sales";
import { after } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { driveProblem, soldPapersAdded } from "@/lib/notify/events";

const MAX_BYTES = 6 * 1024 * 1024;
const ALLOWED = /^(image\/(jpeg|png|webp)|application\/pdf)$/; // a PDF scan is kept as it is and read from Drive's picture of it
const fail = (error: string, status: number) => Response.json({ error }, { status });
const SCREEN = "out" as const;

/** One document photo from Sales: filed in the car's Drive folder by plate as what they say it is, and the checklist updates. */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("Not logged in", 401);
  if (!user.modules.includes("upload")) return fail("You cannot add sold papers.", 403);

  const form = await request.formData().catch(() => null);
  const plate = String(form?.get("plate") ?? "").slice(0, 20);
  const file = form?.get("file");
  if (!form || !plate || !(file instanceof File) || file.size === 0) return fail("Choose a car and a photo.", 400);
  if (!ALLOWED.test(file.type)) return fail("Send a photo (JPEG, PNG or WebP) or a PDF scan.", 415);
  if (file.size > MAX_BYTES) return fail("That photo is too large.", 413);
  const type = form.get("type");
  if (!isPick(SCREEN, type)) return fail("Say what this paper is.", 400);
  const photoNote = String(form.get("photo_note") ?? "").trim().slice(0, 200) || null;

  // The plate must belong to a car that has an AR: never file a photo under a plate nobody has sold.
  // the three OUT photos come in any order (the AR itself is one of them): the scanner places them, so a car with no sale recorded yet is fine
  const found = await lookupForSales(plate, { allowNoSale: true }).catch((e) => ({ ok: false as const, message: docsErrorText(e) }));
  if (!found.ok) return fail(found.message, 409);
  try {
    const result = await uploadPhoto({ area: "out", plate: found.view.plate, actor: user.id, bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type, label: String(form.get("label") ?? "").replace(/[^\w-]+/g, "").slice(0, 20) || undefined, type: type as DocType, photoNote });
    const car = await loadCar(found.view.plate);
    console.info(`[docs] upload status=${result.readStatus}`);
    after(() => soldPapersAdded(found.view.plate, car?.folder.folder_name ?? found.view.plate, user.id));
    after(() => afterReading(found.view.plate).catch(() => undefined)); // the sold papers complete: "move to Sold" (the OUT scanner used to do this)
    return Response.json({ result, view: car ? salesViewOf(car, found.view.buyer, found.view.dealNo) : found.view });
  } catch (err) {
    console.info("[docs] upload status=failed");
    const text = docsErrorText(err);
    after(() => driveProblem(text));
    return fail(text, 422); // not a 5xx: Cloudflare would swap the body for its own error page and the reason would be lost
  }
}
