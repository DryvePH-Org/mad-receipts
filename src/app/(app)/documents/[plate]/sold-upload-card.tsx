/** One line of the after-sale checklist. The AR line has no photo: it is the receipt saved in the app. */
export interface OutItem { key: string; label: string; present: boolean; files: { id: string; name: string; note: string | null; by?: string | null; at?: string }[] }
