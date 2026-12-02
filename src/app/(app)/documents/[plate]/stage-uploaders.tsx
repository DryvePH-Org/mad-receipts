"use client";

import { useRouter } from "next/navigation";
import { DOC_LABELS, type DocType } from "@/lib/docs/types";
import { photoNoteOf, UploadDropzone, useUploadQueue } from "./bulk-upload";

const PDF_OR_IMAGE = "image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf";

/** The OUT documents: any number of photos (the buyer's ID, the deed signed with the buyer, the physical AR). The uploader says what each is; it is filed in the car's folder as an OUT photo. */
export function OutUploader({ plate }: { plate: string }) {
  const router = useRouter();
  const queue = useUploadQueue({
    concurrency: 2, screen: "out",
    process: async (file, item) => {
      const body = new FormData();
      body.set("plate", plate); body.set("file", file, "photo.jpg"); body.set("type", item.pick!);
      const note = photoNoteOf(item);
      if (note) body.set("photo_note", note);
      const res = await fetch("/api/docs/upload", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { result?: { types: string[]; flags: string[]; readStatus: string }; error?: string };
      if (!res.ok || !json.result) throw new Error(json.error ?? "The upload failed. Try again.");
      return { types: json.result.types, flags: json.result.flags };
    },
    onFinished: () => router.refresh(),
  });
  return (
    <div className="space-y-2">
      <UploadDropzone queue={queue} label="the buyer's ID, the deed and the AR" inputId="doc-photos" lines={(i) => <p className="text-muted-foreground">Saved as: {i.pick === "other" ? "Other paper" : DOC_LABELS[i.pick as DocType] ?? i.pick}.</p>} />
      <p className="text-xs text-muted-foreground">Three photos: the buyer&apos;s ID, the deed of sale signed with the buyer, and the physical AR. Say what each one is. Keep the whole page in the picture, flat and well lit.</p>
    </div>
  );
}

/** The papers back from the transfer: any number of photos or PDFs (OR, CR, PNP clearance, macro-etching). The uploader says what each is; the new OR and CR are then read and checked. */
export function TransferUploader({ plate }: { plate: string }) {
  const router = useRouter();
  const queue = useUploadQueue({
    concurrency: 2, screen: "transfer",
    process: async (out, item) => {
      const body = new FormData();
      body.set("plate", plate); body.set("file", out, item.file.name); body.set("tag", item.pick!); body.set("kind", "transfer");
      if (item.copy) body.set("copy", item.copy);
      const note = photoNoteOf(item);
      if (note) body.set("photo_note", note);
      const res = await fetch("/api/docs/archive", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "The upload failed. Try again.");
      return { message: item.pick === "OR" || item.pick === "CR" ? "Saved. Its details are read next; you will be asked to check them." : "Saved." };
    },
    onFinished: () => router.refresh(),
  });
  return (
    <div className="space-y-2">
      <UploadDropzone queue={queue} accept={PDF_OR_IMAGE} label="the papers that came back (OR, CR, PNP clearance, macro-etching)" inputId="transfer-photos" />
      <p className="text-xs text-muted-foreground">Drop all four papers together, photos or PDFs, and say what each one is. The new OR and CR are read and you check their details.</p>
    </div>
  );
}
