import { describe, expect, it } from "vitest";
import { OcrUnavailable, readLines } from "@/lib/docs/ocr/client";

const image = { base64: Buffer.from("fake-jpeg").toString("base64"), mime: "image/jpeg" };
const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the OCR client", () => {
  it("returns the lines", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer(200, { lines: [{ text: "MAKE", score: 0.99, box: [1, 2, 3, 4] }] })();
    }) as unknown as typeof fetch;
    const lines = await readLines(image, { url: "http://ocr:8000", fetchImpl });
    expect(lines).toEqual([{ text: "MAKE", score: 0.99, x0: 1, y0: 2, x1: 3, y1: 4 }]);
    expect(calls[0].url).toBe("http://ocr:8000/read");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(calls[0].init.body as Uint8Array).toString()).toBe("fake-jpeg");
  });

  it("is unavailable without OCR_URL", async () => {
    await expect(readLines(image, { url: "" })).rejects.toBeInstanceOf(OcrUnavailable);
  });

  it("is unavailable on a server error", async () => {
    await expect(readLines(image, { url: "http://ocr:8000", fetchImpl: answer(500, { error: "boom" }) as unknown as typeof fetch })).rejects.toBeInstanceOf(OcrUnavailable);
  });

  it("is unavailable when the service cannot be reached", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(readLines(image, { url: "http://ocr:8000", fetchImpl: down })).rejects.toBeInstanceOf(OcrUnavailable);
  });

  it("drops malformed lines", async () => {
    const fetchImpl = answer(200, { lines: [{ text: "", score: 1, box: [1, 2, 3, 4] }, { text: "X", score: 1, box: ["a", 2, 3, 4] }, { text: "OK", score: 0.5, box: [0, 0, 5, 5] }] }) as unknown as typeof fetch;
    expect(await readLines(image, { url: "http://ocr:8000", fetchImpl })).toEqual([{ text: "OK", score: 0.5, x0: 0, y0: 0, x1: 5, y1: 5 }]);
  });
});
