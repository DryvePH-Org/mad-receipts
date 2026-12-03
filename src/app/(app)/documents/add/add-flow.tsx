"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Camera, CircleAlert, FolderPlus, FolderOpen, Loader2, CarFront, Check, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DOC_LABELS, type DocType } from "@/lib/docs/types";
import type { FolderPreview } from "@/lib/docs/service";
import { SCAN_LABEL, type ScanKey } from "@/lib/cars/scan-keys";
import { FIELD_BY_KEY, formatPlate, type FieldKey } from "@/lib/cars/standards";
import { REQUIRED_DETAILS, type UnitDetailsInput } from "@/lib/docsbible/add-unit";
import type { UnitStatus } from "@/lib/docsbible/add-unit-server";
import { NativeSelect } from "@/components/ui/native-select";
import { addUnitAction, finishAddAction, previewAddAction, unitStatusAction } from "../actions";
import { IMAGE_ACCEPT, PAPER_ACCEPT, prepareImage } from "../upload-photos";
import { photoNoteOf, UploadDropzone, useUploadQueue } from "../[plate]/bulk-upload";

let photoNo = 0;

/** The new car: its plate and details in one form, then the documents. Each photo is filed and read; when the batch ends the team is told once. */
export function AddFlow({ suggestions, initialPlate = "" }: { suggestions: { makes: string[]; colors: string[]; models: string[] }; initialPlate?: string }) {
  const [plate, setPlate] = useState(initialPlate);
  const [preview, setPreview] = useState<FolderPreview | null>(null);
  const [looking, setLooking] = useState(false);
  const [finished, setFinished] = useState<string | null>(null);
  const [unit, setUnit] = useState<UnitStatus | null>(null);
  const [again, setAgain] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [details, setDetails] = useState<UnitDetailsInput>({ make: "", model_variant: "", year_model: "", color: "", category: "NORMAL" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [staged, setStaged] = useState<File[]>([]); // documents chosen in the form: they go to Drive right after the car is saved
  const stagedInput = useRef<HTMLInputElement>(null);
  const scanInput = useRef<HTMLInputElement>(null);
  const [scan, setScan] = useState<{ busy: boolean; filled: ScanKey[]; unread: ScanKey[]; error: string | null; undo: (() => void) | null }>({ busy: false, filled: [], unread: [], error: null, undo: null });

  /** One photo of the CR or OR is read (OCR, no AI) to fill the empty boxes. Nothing is saved: the photo is not kept anywhere. */
  async function scanPhoto(original: File) {
    setScan({ busy: true, filled: [], unread: [], error: null, undo: null });
    try {
      const file = await prepareImage(original);
      const body = new FormData(); body.append("file", file, original.name);
      const res = await fetch("/api/docs/scan-car", { method: "POST", body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setScan({ busy: false, filled: [], unread: [], error: data.error ?? "The photo could not be read. Type the details instead.", undo: null }); return; }
      const { values, unread } = data as { values: Partial<Record<ScanKey, string>>; unread: ScanKey[] };
      const before = { plate, details };
      const filled: ScanKey[] = [];
      const next = { ...details };
      for (const k of Object.keys(values) as ScanKey[]) {
        if (k === "plate") { if (!plate.trim()) { setPlate(values.plate!); filled.push(k); } continue; }
        if (!String(next[k] ?? "").trim()) { (next as Record<string, string>)[k] = values[k]!; filled.push(k); }
      }
      setDetails(next); setErrors({});
      setScan({ busy: false, filled, unread, error: null, undo: () => { setPlate(before.plate); setDetails(before.details); setScan((x) => ({ ...x, filled: [], unread: [], undo: null })); } });
      if (filled.includes("plate")) void check(values.plate!);
    } catch { setScan({ busy: false, filled: [], unread: [], error: "The photo could not be read. Type the details instead.", undo: null }); }
  }

  async function check(typed: string = plate) {
    if (typed.replace(/[^A-Za-z0-9]/g, "").length < 5) return;
    setLooking(true); setFinished(null); setAgain(false); setErrors({}); setFormError(null);
    const [folder, status] = await Promise.all([previewAddAction(typed), unitStatusAction(typed)]);
    setPreview(folder); setUnit(status);
    setLooking(false);
  }

  /** The plate a batch of photos is filed under: fixed when the batch starts, so a plate typed during an upload never takes the rest of the photos. */
  const batchPlate = useRef(plate);
  /** The photos go into the car's Drive folder (made if needed), two at a time, and the scan starts when the last one is in. */
  const queue = useUploadQueue({
    concurrency: 2, screen: "in",
    process: async (file, item) => {
      const body = new FormData();
      body.set("plate", batchPlate.current);
      body.set("file", file, "photo.jpg");
      body.set("label", `doc${++photoNo}`);
      body.set("type", item.pick!);
      if (item.copy) body.set("copy", item.copy);
      const note = photoNoteOf(item);
      if (note) body.set("photo_note", note);
      const res = await fetch("/api/docs/add", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { result?: { types: string[]; flags: string[]; readStatus: string }; error?: string };
      if (!res.ok || !json.result) throw new Error(json.error ?? `The upload failed (error ${res.status}). Try again.`);
      return { types: json.result.types, flags: json.result.flags, message: json.result.readStatus === "failed" ? "Saved in the folder. It could not be read yet; it will be read again." : undefined };
    },
    onFinished: async (saved) => { const p = batchPlate.current; if (saved > 0) await finishAddAction(p).catch(() => undefined); setFinished(p); },
  });
  /** Photos chosen before the car was saved, or added after. */
  function send(files: File[]): boolean {
    if (!files.length || !preview || preview.state === "invalid" || preview.state === "several") return false;
    if (!queue.busy) batchPlate.current = plate;
    setFinished(null); queue.add(files);
    return true;
  }
  // the plate is looked up by itself as it is typed (the folder, and whether the car is already in Gold Aces): there is no Check button
  useEffect(() => {
    if (plate.replace(/[^A-Za-z0-9]/g, "").length < 5) { setPreview(null); setUnit(null); return; }
    const t = setTimeout(() => void check(plate), 500);
    return () => clearTimeout(t);
  }, [plate]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = preview && (preview.state === "existing" || preview.state === "new");
  // the car was saved before its folder was settled: the chosen photos go as soon as it is
  useEffect(() => { if (saved && ready && staged.length && send(staged)) setStaged([]); }, [saved, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const inBible = !!unit && (unit.exists && !again || !!saved);
  const set = (k: keyof UnitDetailsInput, v: string) => { setDetails((d) => ({ ...d, [k]: v })); setErrors((e) => { const { [k]: _gone, ...rest } = e; void _gone; return rest; }); };

  async function saveUnit() {
    setSaving(true); setFormError(null);
    const r = await addUnitAction(plate, details, again);
    setSaving(false);
    if (r.ok) { setSaved(r.plate); if (staged.length && send(staged)) setStaged([]); return; } // photos that cannot go yet (the folder is not settled) stay chosen, and go once it is
    setErrors(r.errors ?? {}); setFormError(r.message);
  }
  // every detail follows its standard format: the pick lists, the capitals, and what will be saved is shown while typing
  const PLAIN: Record<string, string> = { reg_owner_name: "Registered owner (on the CR)", arrival_date: "Date it arrived", cs_no: "CS no", mo_file: "MO file", awarded_to: "Awarded to", encumbrance: "Encumbrance (bank)", category: "Category" };
  const LISTS: Record<string, { id: string; items: string[] }> = { make: { id: "dl-make", items: suggestions.makes }, model_variant: { id: "dl-model", items: suggestions.models }, color: { id: "dl-color", items: suggestions.colors } };
  const field = (k: keyof UnitDetailsInput) => {
    const std = FIELD_BY_KEY.get(k as FieldKey);
    const required = REQUIRED_DETAILS.some((r) => r.key === k);
    const value = details[k] ?? "";
    const checked = std && value.trim() ? std.check(value) : null;
    const error = errors[k] ?? (checked && !checked.ok ? checked.error : null);
    const saveAs = checked?.ok && checked.value && checked.value !== value.trim() ? checked.value : null;
    const list = LISTS[k];
    return (
      <div className="space-y-1.5">
        <Label htmlFor={`u-${k}`}>{(std?.label ?? PLAIN[k] ?? k)}{required ? " *" : ""}</Label>
        {std?.options ? (
          <NativeSelect id={`u-${k}`} value={value} onChange={(e) => set(k, e.target.value)}><option value="">Choose…</option>{std.options.map((o) => <option key={o} value={o}>{k === "spare_key" ? std.show(o) : o}</option>)}</NativeSelect>
        ) : (
          <Input id={`u-${k}`} value={value} list={list && list.items.length ? list.id : undefined} placeholder={std ? `e.g. ${std.hint}` : k === "arrival_date" ? "today if empty" : undefined} autoComplete="off" inputMode={k === "year_model" || k === "mileage" ? "numeric" : undefined} onChange={(e) => set(k, e.target.value)} aria-invalid={!!error} />
        )}
        {list && list.items.length > 0 && <datalist id={list.id}>{list.items.map((o) => <option key={o} value={o} />)}</datalist>}
        {error ? <p className="text-xs text-destructive">{error}</p> : saveAs ? <p className="text-xs text-muted-foreground">Will be saved as <b className="text-foreground">{std?.show(saveAs)}</b></p> : null}
      </div>
    );
  };
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><CarFront className="size-5" aria-hidden /> 1. The new car</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="add-plate">Plate number *</Label>
            <div className="relative">
              <Input id="add-plate" value={plate} disabled={queue.busy} autoComplete="off" autoCapitalize="characters" placeholder="e.g. NKF4771" className="pr-9" onChange={(e) => { setPlate(formatPlate(e.target.value)); setSaved(null); setFinished(null); }} />
              {looking && <Loader2 className="absolute top-2.5 right-3 size-4 animate-spin text-muted-foreground" aria-label="Looking" />}
            </div>
            {queue.busy && <p className="text-xs text-muted-foreground">The plate is locked while the photos upload, so none goes to another car.</p>}
          </div>
          {saved && staged.length > 0 && !ready && <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {staged.length} {staged.length === 1 ? "photo is" : "photos are"} waiting: they go into the car&apos;s folder as soon as it is settled below.</p>}
          {preview && (preview.state === "invalid" || preview.state === "several") && <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{preview.message}</p>}
          {preview?.state === "existing" && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><FolderOpen className="size-4" aria-hidden /> A folder already exists for this plate ({preview.folderName}) in {preview.location === "sold" ? "Sold units" : "Available units"}{preview.files ? `, with ${preview.files} file${preview.files === 1 ? "" : "s"}` : ""}. The documents are added to it.{preview.location === "sold" && <span className="text-amber-800 dark:text-amber-300"> This car is already in Sold units.</span>}</p>
          )}
          {preview?.state === "new" && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><FolderPlus className="size-4" aria-hidden /> There is no folder for this plate yet: {preview.folderName} is made in Available units when you add the first photo.{!preview.inInventory && <span className="text-amber-800 dark:text-amber-300"> The plate is not in the inventory sheet, so the folder is named with the plate only.</span>}</p>
          )}
          {saved ? (
            <p className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200"><Check className="size-4" aria-hidden /> {details.year_model.slice(-2)} {details.make} {details.model_variant} ({saved}) is in Gold Aces.{staged.length === 0 && queue.items.length === 0 ? " Now add its documents." : ""}</p>
          ) : unit?.exists && !again ? (
            <div className="space-y-2 text-sm">
              <p className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200"><Check className="size-4" aria-hidden /> This car is already in Gold Aces: {unit.name}.</p>
              <p className="text-muted-foreground">Add its documents below, or <button type="button" className="underline underline-offset-2" onClick={() => setAgain(true)}>this car arrived again: add it as a new arrival</button>.</p>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void saveUnit(); }}>
              <p className="text-sm text-muted-foreground">{again ? "A second arrival of this plate: the earlier one is kept." : unit ? "This plate is not in Gold Aces yet." : "Type the plate, then the car's details."} Only the plate, brand, make, model (year) and color are needed (*). The rest can be filled in later.</p>
              <div className="space-y-2 rounded-lg border border-dashed p-3 text-sm">
                <p className="font-medium">Quick scan (optional)</p>
                <p className="text-xs text-muted-foreground">Take or choose one photo of the CR or the OR and the empty boxes below are filled in. The photo is only read to fill the boxes: it is not saved anywhere.</p>
                <input ref={scanInput} type="file" accept={IMAGE_ACCEPT} className="sr-only" id="scan-photo" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void scanPhoto(f); }} />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={scan.busy} onClick={() => scanInput.current?.click()}>{scan.busy ? <Loader2 className="animate-spin" /> : <ScanLine />} {scan.busy ? "Reading the photo..." : "Scan a photo"}</Button>
                  {scan.undo && <button type="button" className="text-xs underline underline-offset-2" onClick={scan.undo}>Undo</button>}
                </div>
                {scan.error && <p className="text-amber-800 dark:text-amber-200" role="alert">{scan.error}</p>}
                {!scan.busy && !scan.error && scan.undo && (
                  <p role="status" className="text-xs">{scan.filled.length ? <>Filled from the photo: {scan.filled.map((k) => SCAN_LABEL[k]).join(", ")}. Please check them.</> : "Nothing new to fill: those boxes already have values."}{scan.unread.length > 0 && <> Could not read: {scan.unread.map((k) => SCAN_LABEL[k]).join(", ")}.</>}</p>
                )}
              </div>
              <fieldset className="space-y-3">
                <legend className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">The car</legend>
                <div className="grid gap-4 sm:grid-cols-2">{field("make")}{field("model_variant")}{field("year_model")}{field("color")}</div>
              </fieldset>
              <fieldset className="space-y-3">
                <legend className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">What it is like (optional)</legend>
                <div className="grid gap-4 sm:grid-cols-2">{field("body_type")}{field("trans")}{field("fuel")}{field("mileage")}{field("spare_key")}</div>
              </fieldset>
              <div className="space-y-2 rounded-lg border p-3 text-sm">
                <p className="font-medium">Documents (photos of the papers)</p>
                <p className="text-xs text-muted-foreground">Choose them now and they go into the car&apos;s Google Drive folder, and are scanned, as soon as you save the car. Or add them after saving.</p>
                <input ref={stagedInput} type="file" accept={PAPER_ACCEPT} multiple className="sr-only" id="staged-photos" onChange={(e) => { const chosen = Array.from(e.target.files ?? []); setStaged((s) => [...s, ...chosen]); e.target.value = ""; }} />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => stagedInput.current?.click()}><Camera /> Choose photos</Button>
                  {staged.length > 0 && <span className="text-muted-foreground">{staged.length} {staged.length === 1 ? "photo" : "photos"} chosen</span>}
                  {staged.length > 0 && <button type="button" className="text-xs underline underline-offset-2" onClick={() => setStaged([])}>Clear</button>}
                </div>
              </div>
              <details className="rounded-lg border p-3 text-sm"><summary className="cursor-pointer font-medium">Buying and papers (optional, can be filled in later)</summary>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">{field("reg_owner_name")}{field("buying_source")}{field("arrival_date")}{field("cs_no")}{field("mo_file")}{field("awarded_to")}{field("encumbrance")}{field("category")}</div></details>
              {formError && <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200" role="alert"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{formError}</p>}
              <Button type="submit" disabled={saving || plate.replace(/[^A-Za-z0-9]/g, "").length < 5}>{saving ? <Loader2 className="animate-spin" /> : <CarFront />} {staged.length ? `Save the car and upload ${staged.length} ${staged.length === 1 ? "document" : "documents"}` : "Save the car"}</Button>
            </form>
          )}
        </CardContent>
      </Card>

      {ready && !inBible && unit && <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">Save the car first, then add its documents.</p>}
      {ready && inBible && (
        <Card>
          <CardHeader><CardTitle>2. The documents</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <UploadDropzone queue={queue} label="photos of the documents" inputId="add-photos" lines={(i) => (
              <p className="text-muted-foreground">Saved as: {i.pick ? (DOC_LABELS[i.pick as DocType] ?? i.pick) : "?"}{i.pick === "official_receipt" || i.pick === "certificate_of_registration" ? ". Its details are read next; you will be asked to check them on the car's page." : "."}</p>
            )} />
            <div className="space-y-1 rounded-lg bg-muted p-3 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">Add every paper you have, so the car is ready to scan:</p>
              <p>Every car: the official receipt (OR), the certificate of registration (CR), the seller&apos;s ID, the deed of sale from the owner, and the stencil. A bank or financed car: also the chattel mortgage cancellation or the promissory note. A company: also the secretary&apos;s certificate and the IDs.</p>
              <p>One photo for each paper, and say what each one is. Keep each page whole, flat and well lit. You can add more later.</p>
            </div>
            {finished && <p className="flex flex-wrap items-center gap-3 text-sm">Saved. Open the car to check the OR and CR details when they have been read. <Button size="sm" nativeButton={false} render={<Link href={`/documents/${finished}`} />}>Open this car</Button></p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
