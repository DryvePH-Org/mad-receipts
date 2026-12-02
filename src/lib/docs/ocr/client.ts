import "server-only";

// The OCR service (ocr/server.py, the `ocr` container): it returns every line of text on a photo with its box and how sure it is.
// It knows nothing about papers; src/lib/docs/ocr/orcr.ts finds the OR/CR details in the lines.

export interface OcrLine { text: string; score: number; x0: number; y0: number; x1: number; y1: number }

/** OCR is turned off (no OCR_URL), down, too slow or answered with an error. The OR/CR check form then opens empty. */
export class OcrUnavailable extends Error {}

const FIVE_MINUTES = 300_000;

export async function readLines(image: { base64: string; mime: string }, opts: { url?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<OcrLine[]> {
  const base = (opts.url ?? process.env.OCR_URL ?? "").trim().replace(/\/$/, "");
  if (!base) throw new OcrUnavailable("OCR is turned off (no OCR_URL).");
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${base}/read`, {
      method: "POST", headers: { "content-type": image.mime }, body: new Uint8Array(Buffer.from(image.base64, "base64")),
      signal: AbortSignal.timeout(opts.timeoutMs ?? FIVE_MINUTES),
    });
  } catch (err) {
    throw new OcrUnavailable(`The OCR service could not be reached: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new OcrUnavailable(`The OCR service answered ${res.status}.`);
  const body = (await res.json().catch(() => null)) as { lines?: unknown } | null;
  if (!body || !Array.isArray(body.lines)) throw new OcrUnavailable("The OCR service sent an answer that could not be read.");
  return body.lines.flatMap((l): OcrLine[] => {
    const line = l as { text?: unknown; score?: unknown; box?: unknown };
    const box = Array.isArray(line.box) ? line.box : [];
    if (typeof line.text !== "string" || !line.text.trim() || typeof line.score !== "number" || box.length !== 4 || !box.every((v) => typeof v === "number")) return [];
    const [x0, y0, x1, y1] = box as number[];
    return [{ text: line.text, score: line.score, x0, y0, x1, y1 }];
  });
}
