import type { Detection } from "@/lib/docs/types";
import type { Difference } from "@/lib/docs/analyze";
import type { OrcrField, OrcrKind } from "@/lib/docs/ocr/fields";
import type { CaseType } from "@/lib/docs/types";
import type { Rules, StageModel } from "@/lib/docs/stage";

export interface FileView {
  id: string; rotation: number; name: string; url: string | null; source: string; readStatus: string; readError: string | null;
  /** who added the photo (a person of the app) and when it came into the folder; null name: it was already in the Drive folder */
  uploadedBy: string | null; addedAt: string;
  types: string[]; manual: boolean; edited: boolean; reviewed: string[]; flags: string[]; duplicateOf: string | null; confidence: number | null;
  /** what the bot saw on this photo, shown under "What the bot saw" */
  seen: { detections: Detection[]; notes: string | null };
  /** the car's plate (for "Use the paper's value") */
  plate: string;
  /** an OR or CR: what OCR read, waiting for a person to check it (Docs/OCR_READER_DESIGN.md) */
  check: { kind: OrcrKind; values: Partial<Record<OrcrField, string>>; unsure: OrcrField[]; unavailable: boolean; copy: "original" | "photocopy" | null } | null;
  /** who confirmed the details, and when */
  checkedBy: string | null; checkedAt: string | null;
  /** checked values that are not what Car Inventory has */
  differences: Difference[];
  /** why it was uploaded although the photo check warned */
  photoNote: string | null;
}

export interface CarViewData {
  plate: string; plateDisplay: string; name: string; location: "available" | "sold"; match: "linked" | "none" | "several"; folderUrl: string | null;
  candidates: { id: string; name: string; url: string; root: string }[];
  caseType: CaseType; suggestedCase: CaseType; caseReason: string; caseSource: "auto" | "manual";
  deal: { id: string; dealNo: string; buyerName: string; hasReceipt: boolean } | null;
  items: { key: string; label: string; stage: "available" | "sold"; present: boolean; fileIds: string[]; optional: boolean }[];
  files: FileView[];
  /** the grokbot reads the photos (together, in the background) instead of a picture API */
  botMode: boolean; scanning: boolean;
  /** the car's OR expiry date (YYYY-MM-DD), or null */
  orExpiry: string | null; orState: { state: "overdue" | "soon" | "ok" | "unknown"; days: number | null };
  /** what the bots are doing or waiting to do for this car, with the place in line */
  botWork: { label: string; waiting: boolean }[];
  /** the last scan the bot finished for this car: when, how long, how many photos, and how it ended */
  lastScan: { at: string; seconds: number | null; photos: number; ok: boolean; error: string | null } | null;
  scanned: boolean; pending: number; failed: number; statusLabel: string; statusKey: string;
  isAdmin: boolean;
  /** this person has the Transactions pages, so the deal can be opened */
  dealLinks: boolean;
}

export type { Rules, StageModel };
