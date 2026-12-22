// The notice to the pricing group when a new car arrives and waits in "New cars to price". Pure code so it can be tested; it is sent from notify/events.ts.

export interface PricingCar {
  plate_no: string; plate_display?: string | null;
  year_model?: string | null; make?: string | null; model_variant?: string | null; color?: string | null;
  trans?: string | null; fuel?: string | null; mileage?: number | string | null;
}

const clean = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

/** "45,000 km", or "" when there is no mileage. */
export function mileageText(v: number | string | null | undefined): string {
  const n = Number(clean(v).replace(/[^\d.]/g, ""));
  return clean(v) && Number.isFinite(n) && n > 0 ? `${Math.round(n).toLocaleString("en-US")} km` : "";
}

/**
 * 🏷️ New car for pricing
 * 2019 TOYOTA VIOS 1.3 E · WHITE
 * NKF 4771 · AT · GAS · 45,000 km
 */
export function pricingNoticeText(car: PricingCar): string {
  const year = clean(car.year_model);
  const fullYear = /^\d{2}$/.test(year) ? `${Number(year) >= 50 ? "19" : "20"}${year}` : year; // the register keeps "19" for 2019
  const name = [fullYear, clean(car.make), clean(car.model_variant)].filter(Boolean).join(" ") || "A new car";
  const color = clean(car.color);
  const facts = [clean(car.plate_display) || clean(car.plate_no), clean(car.trans), clean(car.fuel), mileageText(car.mileage)].filter(Boolean).join(" · ");
  return [`🏷️ New car for pricing`, `${name}${color ? ` · ${color}` : ""}`, facts].join("\n");
}
