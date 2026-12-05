import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A real iPhone-style HEIC (96 x 64, made with macOS sips), and the JPEG the route files in its place.
const HEIC = Uint8Array.from(Buffer.from("AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABhW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAOVpcHJwAAAAxGlwY28AAAATY29scm5jbHgAAgACAAaAAAAADGNsbGkAywBAAAAAFGlzcGUAAAAAAAAAYAAAAEAAAAAJaXJvdAAAAAAQcGl4aQAAAAADCAgIAAAAcGh2Y0MBA3AAAACwAAAAAAAe8AD8/fj4AAALA6AAAQAXQAEMAf//A3AAAAMAsAAAAwAAAwAecCShAAEAIkIBAQNwAAADALAAAAMAAAMAHqAUIEHBD4h7kWVTcCAgYAiiAAEACUQBwGFyyEBTJAAAABlpcG1hAAAAAAAAAAEAAQaBAgOEBYYAAAAeaWxvYwAAAABEAAABAAEAAAABAAABuQAAAPEAAAABbWRhdAAAAAAAAAEBAAAA7SgBr6P4gEaHuYhDqlNJgA/9gwDv6bmj4Z4ZXJGyHlwpJUhwh0IWS1V2XV1J0HGXNGJ27i5QnOhEk7PhmGphCLTVGRBnOkCpWzO52IoEBPIaGJZWWsp65mcXYTaZM3UNvMAYLKpTKFrPwjjgAsBwxrXVov/++BV/4sMf+M2iH/0YeXH5Z39d3XZpRofdaqEk8VAVTCa3U5qfdwe0qzxGbn7UJVeQIM7bVRVbAFuow+tn5z2jE4VM+CBUHv3dK93H6mNVFUv2FQHs40GEf5LRX0gvxyJIGW4gU6Fcs5z2ZUiox6N/o7VXVbFP5xn/wA==", "base64"));

describe("DocsBot's photos become the page's JPEG", () => {
  it("decodes a HEIC photo into a JPEG of the same size", async () => {
    const { photoToJpeg } = await import("@/lib/docs/photo-convert");
    const out = await photoToJpeg(HEIC, "heic");
    expect([out[0], out[1], out[2]]).toEqual([0xff, 0xd8, 0xff]);
    const sharp = (await import("sharp")).default;
    expect(await sharp(out).metadata()).toMatchObject({ format: "jpeg", width: 96, height: 64 });
  });
  it("brings a big photo down to 2400 px on its longest side, and refuses bytes that are not a picture", async () => {
    const sharp = (await import("sharp")).default;
    const big = new Uint8Array(await sharp({ create: { width: 4032, height: 3024, channels: 3, background: "#c87828" } }).png().toBuffer());
    const { photoToJpeg } = await import("@/lib/docs/photo-convert");
    expect(await sharp(await photoToJpeg(big, "png")).metadata()).toMatchObject({ format: "jpeg", width: 2400, height: 1800 });
    await expect(photoToJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), "jpeg")).rejects.toThrow();
  });
  it("a car page's HEIC the browser could not convert is filed as JPEG; other files pass as they are", async () => {
    const { heicUploadToJpeg } = await import("@/lib/docs/photo-convert");
    const out = await heicUploadToJpeg(new File([HEIC], "IMG_0001.HEIC", { type: "" }));
    expect([out.type, out.name]).toEqual(["image/jpeg", "IMG_0001.jpg"]);
    expect([...new Uint8Array(await out.arrayBuffer()).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const pdf = new File(["%PDF"], "deed.pdf", { type: "application/pdf" });
    expect(await heicUploadToJpeg(pdf)).toBe(pdf);
    await expect(heicUploadToJpeg(new File(["not a photo"], "x.heic", { type: "image/heic" }))).rejects.toThrow();
  });
});
