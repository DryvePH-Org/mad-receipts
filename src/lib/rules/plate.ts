/** Plates are the inventory key: uppercase letters and digits only ("nkf-4771" → "NKF4771"). */
export function normalizePlate(plate: unknown): string {
  return String(plate ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
