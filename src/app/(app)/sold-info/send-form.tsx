"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { DOC_LABEL, DOCS, KIND_LABEL, KINDS, NEEDS, type SoldSheetDoc, type SoldSheetKind } from "@/lib/soldinfo/request-plan";
import { IMAGE_ACCEPT, prepareImage } from "../documents/upload-photos";
import { createSoldSheetRequestAction, sendSoldSheetRequestAction } from "./actions";

// Sending a sold car's papers to the sheet grokbot from MAD, instead of its Telegram chat: what happened, what the person knows, and the photos.
// The request is made first, each photo follows on its own (made a JPEG of at most 2400 px in the browser, like Add Documents), then it is sent.

interface Picked { file: File; doc: SoldSheetDoc }
const guess: SoldSheetDoc[] = ["cr", "or", "buyer_id"];

export function SoldSheetSendForm({ plate: fixedPlate }: { plate?: string }) {
  const router = useRouter();
  const [kind, setKind] = useState<SoldSheetKind>("new_sale");
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  function pick(list: FileList | null) {
    if (!list) return;
    setPhotos((p) => [...p, ...[...list].map((file, i) => ({ file, doc: kind === "new_sale" ? guess[p.length + i] ?? "other" : NEEDS[kind][0] ?? "other" }))].slice(0, 15));
  }

  async function submit(form: HTMLFormElement) {
    const data = Object.fromEntries(new FormData(form).entries());
    if (fixedPlate) data.plate = fixedPlate;
    if (!photos.length) { setErrors({ photos: "Add the photos (the CR, the OR, the buyer's ID...)." }); return; }
    setErrors({}); setBusy("Saving…");
    try {
      const made = await createSoldSheetRequestAction({ ...data, kind });
      if (!made.ok) { setErrors(made.errors); setBusy(null); return; }
      for (const [i, p] of photos.entries()) {
        setBusy(`Photo ${i + 1} of ${photos.length}…`);
        const ready = await prepareImage(p.file);
        const body = new FormData(); body.set("request_id", made.id); body.set("doc", p.doc); body.set("file", ready);
        const res = await fetch("/api/soldsheet/photo", { method: "POST", body });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (!res.ok || !json?.ok) throw new Error(`Photo ${i + 1} (${p.file.name}): ${json?.error ?? `the server said ${res.status}`}`);
      }
      setBusy("Sending to the grokbot…");
      const sent = await sendSoldSheetRequestAction(made.id);
      if (!sent.ok) throw new Error(sent.error);
      toast.success(sent.waiting ? `Saved for ${made.plate}. The sheet grokbot is not connected yet: it gets this as soon as it is.` : `Sent to the sheet grokbot for ${made.plate}. Its answer shows below when the sheet is written.`, { duration: 8000 });
      form.reset(); setPhotos([]); router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send it. Try again.");
    }
    setBusy(null);
  }

  const missing = NEEDS[kind].filter((d) => !photos.some((p) => p.doc === d));
  const err = (k: string) => (errors[k] ? <p className="text-xs text-destructive">{errors[k]}</p> : null);
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        {!fixedPlate && <div className="space-y-1"><Label htmlFor="ss-plate">Plate</Label><Input id="ss-plate" name="plate" placeholder="NKF 4771" autoComplete="off" />{err("plate")}</div>}
        <div className="space-y-1"><Label htmlFor="ss-kind">What happened</Label>
          <NativeSelect id="ss-kind" value={kind} onChange={(e) => setKind(e.target.value as SoldSheetKind)}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</NativeSelect>{err("kind")}</div>
        {kind === "new_sale" && <>
          <div className="space-y-1"><Label htmlFor="ss-agent">Sales agent</Label><Input id="ss-agent" name="sales_agent" placeholder="DAVID" />{err("sales_agent")}</div>
          <div className="space-y-1"><Label htmlFor="ss-date">Date sold</Label><Input id="ss-date" name="date_sold" type="date" />{err("date_sold")}</div>
          <div className="space-y-1"><Label htmlFor="ss-trans">Transmission</Label><NativeSelect id="ss-trans" name="transmission" defaultValue=""><option value="">As on the papers</option><option>AT</option><option>MT</option><option>CVT</option></NativeSelect>{err("transmission")}</div>
          <div className="space-y-1"><Label htmlFor="ss-price">Agreed price (if not written on the CR/OR)</Label><Input id="ss-price" name="agreed_price" inputMode="numeric" placeholder="460000" />{err("agreed_price")}</div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="ss-addr">Buyer address (only if not the one on the ID)</Label><Input id="ss-addr" name="buyer_address" />{err("buyer_address")}</div>
        </>}
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="ss-note">Note for the grokbot (optional)</Label><Input id="ss-note" name="note" placeholder="corporate buyer, see the Secretary's Certificate" /></div>
      </div>

      <details className="rounded-lg bg-muted p-3 text-sm">
        <summary className="cursor-pointer">Which row (optional: the grokbot chooses by itself)</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="space-y-1"><Label htmlFor="ss-row">Write in row</Label><Input id="ss-row" name="row" inputMode="numeric" placeholder="311" />{err("row")}</div>
          <div className="space-y-1"><Label htmlFor="ss-from">Or insert between rows</Label><div className="flex gap-2"><Input id="ss-from" name="between_from" inputMode="numeric" placeholder="310" aria-label="From row" /><Input name="between_to" inputMode="numeric" placeholder="311" aria-label="To row" /></div>{err("between")}</div>
          <label className="flex items-center gap-2 self-end pb-2"><input type="checkbox" name="replace" /> It may overwrite that row</label>
        </div>
      </details>

      <div className="space-y-2">
        <Label htmlFor="ss-photos">Photos</Label>
        <Input id="ss-photos" type="file" accept={IMAGE_ACCEPT} multiple onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
        {err("photos")}
        {photos.length > 0 && <ul className="space-y-2">{photos.map((p, i) => (
          <li key={`${p.file.name}-${i}`} className="flex flex-wrap items-center gap-2 rounded-lg ring-1 ring-foreground/10 p-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{p.file.name}</span>
            <NativeSelect aria-label={`What ${p.file.name} is`} value={p.doc} onChange={(e) => setPhotos((list) => list.map((x, j) => (j === i ? { ...x, doc: e.target.value as SoldSheetDoc } : x)))} className="w-48">
              {DOCS.map((d) => <option key={d} value={d}>{DOC_LABEL[d]}</option>)}</NativeSelect>
            <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${p.file.name}`} onClick={() => setPhotos((list) => list.filter((_, j) => j !== i))}><X /></Button>
          </li>))}</ul>}
        {missing.length > 0 && <p className="text-xs text-muted-foreground">Usually needed for this: {missing.map((d) => DOC_LABEL[d]).join(", ")}.</p>}
      </div>
      {errors.form && <p className="text-sm text-destructive">{errors.form}</p>}
      <Button type="submit" disabled={busy !== null}>{busy ? <Loader2 className="animate-spin" /> : <Send />} {busy ?? "Send to the sheet grokbot"}</Button>
    </form>
  );
}
