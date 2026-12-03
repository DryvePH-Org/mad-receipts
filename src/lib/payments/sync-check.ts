import { plateOf } from "./parse";

// The check the passbook copy makes before it replaces a sales tab. Pure.

/** A sales tab where rows have plates but none could be read as a sale: its layout changed. The last good copy is kept and the Super Admin is told. */
export function unreadLayout(cells: string[][], sales: number): string | null {
  const withPlate = cells.filter((r) => r.some((c) => { const p = plateOf(c); return /^[A-Z]{2,3}\d{3,4}$/.test(p) && /[A-Z]/.test(c); })).length;
  return withPlate >= 3 && sales === 0 ? `${withPlate} rows have a plate but no sale could be read: the tab's columns changed (Gold Aces kept the last good copy)` : null;
}
