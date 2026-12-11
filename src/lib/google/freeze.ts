// The Google Sheets freeze: while it is on, the app writes to NO sheet (the receipts log and the inventory status). Reading is not affected, and
// the work waits as pending sync jobs, so nothing is lost. SHEETS_WRITES decides: empty = frozen; "on" = writing is allowed.
// (The Docs Bible is in the database and is never written to a sheet.)
// Every write goes through the places that call this, so there is no way around it by accident.
// The one exception is the repairs sheet (REPAIRS_SHEET_ID): MAD alone writes it, as a copy of its own repair jobs, so it never waits for the freeze.

const mode = () => (process.env.SHEETS_WRITES ?? "").trim().toLowerCase();

export const sheetsFrozen = (): boolean => mode() !== "on";

export const FROZEN_MESSAGE = "Google Sheets are frozen: the app is not writing to any sheet right now. Reading still works, and the updates wait and are not lost.";

export class SheetsFrozenError extends Error {
  constructor() { super(FROZEN_MESSAGE); }
}

/** The repairs sheet, a copy MAD writes alone: written even while the other sheets are frozen. */
export const isRepairsSheet = (spreadsheetId?: string): boolean => !!spreadsheetId && spreadsheetId === (process.env.REPAIRS_SHEET_ID ?? "").trim();

export function assertSheetsWritable(spreadsheetId?: string): void {
  if (sheetsFrozen() && !isRepairsSheet(spreadsheetId)) throw new SheetsFrozenError();
}
