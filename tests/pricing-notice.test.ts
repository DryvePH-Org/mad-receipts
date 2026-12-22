import { describe, expect, it } from "vitest";
import { mileageText, pricingNoticeText } from "@/lib/cars/pricing-notice";

describe("the pricing group's notice for a new car", () => {
  it("shows the year, brand, model, color, plate, transmission, fuel, and mileage only", () => {
    const text = pricingNoticeText({ plate_no: "NKF4771", plate_display: "NKF 4771", year_model: "19", make: "TOYOTA", model_variant: "VIOS 1.3 E", color: "WHITE", trans: "AT", fuel: "GAS", mileage: "45000" });
    expect(text).toBe("🏷️ New car for pricing\n2019 TOYOTA VIOS 1.3 E · WHITE\nNKF 4771 · AT · GAS · 45,000 km");
  });

  it("leaves out what is not known", () => {
    const text = pricingNoticeText({ plate_no: "NKF4771", make: "HONDA", model_variant: "CITY" });
    expect(text).toBe("🏷️ New car for pricing\nHONDA CITY\nNKF4771");
  });

  it("reads old two-digit years and mileage written with commas", () => {
    expect(pricingNoticeText({ plate_no: "ABC123", year_model: "98", make: "NISSAN" })).toContain("1998 NISSAN");
    expect(mileageText("12,345 km")).toBe("12,345 km");
    expect(mileageText("0")).toBe("");
    expect(mileageText(null)).toBe("");
  });
});
