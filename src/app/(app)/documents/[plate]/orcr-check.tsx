"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { checkOrcrValue, FIELDS_OF, orcrLabel, REQUIRED, type OrcrField, type OrcrKind } from "@/lib/docs/ocr/fields";
import { confirmOrcrAction } from "../actions";

/** What each box expects, under it, while it is empty. */
const HINT: Partial<Record<OrcrField, string>> = { plate: "Like NKF4771 (blank on many CRs)", yearModel: "Four digits, like 2017", chassisNo: "17 letters and digits", validUntil: "Like 2027-05-01", documentDate: "Like 2026-05-13", lender: "The bank, if any" };

/**
 * The OR/CR check (Docs/OCR_READER_DESIGN.md): every detail OCR read, in a box the person checks against the paper in their hand. A box OCR was
 * unsure of is marked; a value that does not fit Gold Aces' format can still be kept when the paper really says it. Nothing counts until Confirm.
 */
export function OrcrCheck({ fileId, kind, values: read, unsure, unavailable, copy: copyRead, onDone }: {
  fileId: string; kind: OrcrKind; values: Partial<Record<OrcrField, string>>; unsure: OrcrField[]; unavailable: boolean; copy: "original" | "photocopy" | null; onDone?: () => void;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [values, setValues] = useState<Partial<Record<OrcrField, string>>>(read);
  const [asPrinted, setAsPrinted] = useState<OrcrField[]>([]);
  const [copy, setCopy] = useState<"original" | "photocopy" | null>(copyRead);
  const [errors, setErrors] = useState<Partial<Record<OrcrField, string>>>({});
  const fields = FIELDS_OF[kind];
  const required = REQUIRED[kind];
  const toLook = fields.filter((f) => unsure.includes(f) || (required.includes(f) && !read[f])).length;

  const set = (f: OrcrField, v: string) => { setValues((x) => ({ ...x, [f]: v })); setErrors((e) => { const { [f]: _gone, ...rest } = e; void _gone; return rest; }); };
  const confirm = () => start(async () => {
    if (!copy) { toast.error("Say whether it is the original or a photocopy."); return; }
    const r = await confirmOrcrAction(fileId, { values, asPrinted, copy });
    if (r.ok) { toast.success(r.message); onDone?.(); router.refresh(); return; }
    if (r.fields) setErrors(r.fields);
    toast.error(r.message);
  });

  return (
    <section aria-label={`Check the ${kind.toUpperCase()}`} className="space-y-4 rounded-lg border-2 border-primary/30 p-3">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 font-medium"><ShieldCheck className="size-4 text-primary" aria-hidden /> Check the {kind === "cr" ? "CR" : "OR"} against the paper</h3>
        <p className="text-sm text-muted-foreground">
          {unavailable ? "The reader could not read this photo. Type the details from the paper." : toLook ? `Look at every box. ${toLook} ${toLook === 1 ? "is" : "are"} marked: the reader was not sure, or found nothing.` : "Look at every box against the paper, then confirm."}
        </p>
      </div>

      <div className="grid gap-3">
        {fields.map((f) => {
          const v = values[f] ?? "";
          const live = v.trim() ? checkOrcrValue(f, v) : null;
          const odd = live && !live.ok;
          const marked = unsure.includes(f) || (required.includes(f) && !read[f]);
          const error = errors[f];
          const id = `orcr-${fileId}-${f}`;
          return (
            <div key={f} className="space-y-1">
              <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
                {orcrLabel(kind, f)}{required.includes(f) && <span className="text-destructive" aria-hidden>*</span>}
                {marked && !error && <span className="inline-flex items-center gap-1 text-xs font-normal text-amber-800 dark:text-amber-300"><CircleAlert className="size-3.5" aria-hidden />Check this one</span>}
              </label>
              <Input id={id} value={v} maxLength={80} aria-invalid={!!error || undefined} aria-describedby={error || odd ? `${id}-why` : undefined}
                className={marked && !error ? "border-amber-500 focus-visible:border-amber-500" : undefined} placeholder={HINT[f]} onChange={(e) => set(f, e.target.value)} />
              {(error || odd) && (
                <div id={`${id}-why`} className="space-y-1 text-xs">
                  <p className={error ? "text-destructive" : "text-amber-800 dark:text-amber-300"}>{error ?? (live && !live.ok ? live.reason : "")}</p>
                  {odd && (
                    <label className="flex items-center gap-2 text-muted-foreground">
                      <input type="checkbox" className="size-4" checked={asPrinted.includes(f)} onChange={(e) => { setAsPrinted((x) => (e.target.checked ? [...x, f] : x.filter((y) => y !== f))); setErrors((er) => { const { [f]: _gone, ...rest } = er; void _gone; return rest; }); }} />
                      This is how it is printed
                    </label>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="space-y-1.5">
        <p className="text-sm font-medium">The paper is <span className="text-destructive" aria-hidden>*</span></p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Original or photocopy">
          {(["original", "photocopy"] as const).map((c) => <Button key={c} type="button" size="sm" variant={copy === c ? "default" : "outline"} aria-pressed={copy === c} onClick={() => setCopy(c)}>{c === "original" ? "The original" : "A photocopy"}</Button>)}
        </div>
      </div>

      <Button className="w-full" disabled={busy} onClick={confirm}>{busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Confirm: these details match the paper</Button>
    </section>
  );
}
