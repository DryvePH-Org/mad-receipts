import { getCurrentUser } from "@/lib/auth";
import { addSoldSheetPhoto } from "@/lib/soldinfo/requests";

const MAX_BYTES = 8 * 1024 * 1024; // the browser has already made it a JPEG of at most 2400 px (about 1-3 MB); under the server's 12 MB request limit
const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

/** One photo of a SOLD INFORMATION request (the page sends each photo on its own, then sends the request). Whoever has Sold information. */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("Not logged in", 401);
  if (!user.modules.includes("soldinfo")) return fail("You do not have the Sold information module.", 403);
  const form = await request.formData().catch(() => null);
  const id = String(form?.get("request_id") ?? ""), doc = String(form?.get("doc") ?? ""), file = form?.get("file");
  if (!form || !/^[0-9a-f-]{36}$/i.test(id) || !(file instanceof File) || file.size === 0) return fail("Choose a photo.", 400);
  if (file.size > MAX_BYTES) return fail("That photo is too large.", 413);
  try {
    const r = await addSoldSheetPhoto(id, doc, new Uint8Array(await file.arrayBuffer()), user.id);
    return r.ok ? Response.json({ ok: true, name: r.name }) : fail(r.error, r.status);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Could not keep the photo.", 422); // 422, not 5xx: Cloudflare replaces a 5xx body with its own page
  }
}
