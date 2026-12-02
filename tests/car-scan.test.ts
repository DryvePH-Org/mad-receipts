import { describe, expect, it } from "vitest";
import { scanCarPhoto, scanToForm, fakeScan, CarScanError } from "@/lib/cars/car-scan";
import { OcrUnavailable, type OcrLine } from "@/lib/docs/ocr/client";
import crOld from "./fixtures/ocr/cr-old.json";
import orLtms from "./fixtures/ocr/or-ltms.json";

const mvInquiry = {
  legible: true, plate: "NBD2426", make_brand: "Nissan", series: "TERRA 2.5L EL M", year_model: "2019", color: "FIERY RED", body_type: "SUV", fuel: "DIESEL",
  odometer: "0 km", owner_name: null, encumbered_to: "PHILIPPNE BUSINESS BANK",
};

describe("car scan: a reading becomes form values", () => {
  it("maps the LTO MV Inquiry sample through the standards", () => {
    const { values, unread } = scanToForm(mvInquiry);
    expect(values).toEqual({
      plate: "NBD2426", make: "NISSAN", model_variant: "TERRA 2.5L EL M", year_model: "2019", color: "FIERY RED", body_type: "SUV", fuel: "DIESEL",
      encumbrance: "PHILIPPNE BUSINESS BANK",
    });
    expect(unread).toEqual([]);
  });
  it("ignores a zero odometer, keeps a real one", () => {
    expect(scanToForm(mvInquiry).values.mileage).toBeUndefined();
    expect(scanToForm({ ...mvInquiry, odometer: "45,000 km" }).values.mileage).toBe("45000");
  });
  it("leaves out what does not fit and lists the expected boxes it could not fill", () => {
    const { values, unread } = scanToForm({ legible: true, plate: "12", make_brand: "Toyota", fuel: "kerosene", encumbered_to: "N/A" });
    expect(values).toEqual({ make: "TOYOTA" });
    expect(unread).toEqual(["plate", "model_variant", "year_model", "color"]);
  });
  it("takes the owner from a CR", () => {
    expect(scanToForm({ legible: true, owner_name: "lim,  maria" }).values.reg_owner_name).toBe("LIM, MARIA");
  });
});

describe("car scan: the OCR reader (no AI)", () => {
  const img = { base64: "AAAA", mime: "image/jpeg" };
  it("fills the form from a CR", async () => {
    const r = await scanCarPhoto(img, async () => crOld as OcrLine[]);
    expect(r.values).toMatchObject({ make: "FORD", model_variant: "RANGER DBL 2.2L", year_model: "2017", body_type: "PICK-UP", fuel: "DIESEL", reg_owner_name: "JUAN P DELA CRUZ" });
    expect(r.values.plate).toBeUndefined(); // blank on this CR
  });
  it("fills the form from an OR, colour included", async () => {
    const r = await scanCarPhoto(img, async () => orLtms as OcrLine[]);
    expect(r.values).toMatchObject({ plate: "ZZT4821", color: "COOL WHITE", year_model: "2017", fuel: "DIESEL" });
  });
  it("says so when the photo is not an OR or CR it knows", async () => {
    await expect(scanCarPhoto(img, async () => [{ text: "MV INQUIRY DETAIL", score: 1, x0: 0, y0: 0, x1: 100, y1: 20 }])).rejects.toThrow(/not an OR or CR/);
  });
  it("says so when the reader is off", async () => {
    await expect(scanCarPhoto(img, async () => { throw new OcrUnavailable("off"); })).rejects.toBeInstanceOf(CarScanError);
  });
  it("has a fake reader by file name", () => {
    expect(fakeScan("scan.jpg").make_brand).toBe("NISSAN");
    expect(fakeScan("blurry.jpg").legible).toBe(false);
  });
});
