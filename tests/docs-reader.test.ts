import { describe, expect, it } from "vitest";
import { cleanPlate, fakeReading, readDocument, readerPrompt } from "@/lib/docs/reader";
import { plateOfFolderName } from "@/lib/docs/bridge";
import { syncTargets, type SyncContext, type SyncDeps } from "@/lib/sync/targets";

const image = { base64: "AAAA", mime: "image/jpeg" };

describe("plates the reader gives", () => {
  it("keeps real plates and drops numbers it mistook for one", () => {
    for (const ok of ["NBR 9511", "AAX-3622", "WOB609", "TIM89", "UHK 173", "123 ABC"]) expect(cleanPlate(ok)).toBe(ok);
    for (const bad of ["1340-00000542367", "BYD472QA", "L152134", "LAZ140421", "0109997", "NO.1-24-0193", "", null]) expect(cleanPlate(bad)).toBeNull();
  });
  it("the paper form of the dealership and the transmittal are recognised, not 'other'", async () => {
    const r = await readDocument(image, async () => JSON.stringify({ legible: true, documents: [{ type: "acknowledgement_receipt", confidence: 0.95, buyer_name: "ROCHELLE TAMUNDONG", document_number: "2516" }, { type: "transmittal_receipt", confidence: 0.9, plate: "1340-00000542367" }] }));
    expect(r.detections.map((d) => d.type)).toEqual(["acknowledgement_receipt", "transmittal_receipt"]);
    expect(r.detections[1].plate).toBeNull();
  });
});

describe("dates and lenders for the pricelist", () => {
  it("keeps the valid-until date only when it is a full date, and the lender as printed", async () => {
    const r = await readDocument(image, async () => JSON.stringify({ legible: true, rotation: 0, documents: [
      { type: "official_receipt", confidence: 0.9, valid_until: "2027-02-01" },
      { type: "chattel_cancellation", confidence: 0.9, lender_name: " EASTWEST BANK ", valid_until: "02/2027" },
    ] }));
    expect(r.detections[0]).toMatchObject({ validUntil: "2027-02-01", lender: null });
    expect(r.detections[1]).toMatchObject({ validUntil: null, lender: "EASTWEST BANK" });
  });
});

describe("the two kinds of official receipt, the deeds and the new papers", () => {
  it("keeps which official receipt it is (big registration OR or small last OR) only on an OR, and open or closed only on a deed", async () => {
    const one = async (doc: Record<string, unknown>) => (await readDocument(image, async () => JSON.stringify({ legible: true, rotation: 0, documents: [{ confidence: 0.9, ...doc }] }))).detections[0];
    expect(await one({ type: "official_receipt", or_kind: "registration" })).toMatchObject({ orKind: "registration", deedKind: null });
    expect(await one({ type: "official_receipt", or_kind: "last" })).toMatchObject({ orKind: "last" });
    expect(await one({ type: "official_receipt", or_kind: "something else" })).toMatchObject({ orKind: null });
    expect(await one({ type: "certificate_of_registration", or_kind: "last" })).toMatchObject({ orKind: null });
    expect(await one({ type: "deed_of_sale", deed_kind: "closed", or_kind: "last" })).toMatchObject({ deedKind: "closed", orKind: null });
    expect(await one({ type: "deed_of_sale", deed_kind: "nonsense" })).toMatchObject({ deedKind: null });
    expect(await one({ type: "deed_of_sale", notarized: true })).toMatchObject({ notarized: true });
    expect(await one({ type: "deed_of_sale", notarized: "no" })).toMatchObject({ notarized: false });
    expect(await one({ type: "deed_of_sale", notarized: "maybe" })).toMatchObject({ notarized: null });
    expect(await one({ type: "official_receipt", notarized: true })).toMatchObject({ notarized: null });
  });
  it("knows the SPA and the other new papers", async () => {
    const read = async (types: string[]) => (await readDocument(image, async () => JSON.stringify({ legible: true, rotation: 0, documents: types.map((type) => ({ type, confidence: 0.9 })) }))).detections.map((d) => d.type);
    expect(await read(["spa", "ex_oficio_sheriff", "voluntary_documents"])).toEqual(["spa", "ex_oficio_sheriff", "voluntary_documents"]);
    expect(await read(["secretary_certificate_jfp", "notarized_undertaking", "sec_document"])).toEqual(["secretary_certificate_jfp", "notarized_undertaking", "sec_document"]);
  });
});

describe("the AR: the money received and its date", () => {
  it("reads the amount as a plain number and the date as a full date, only on an acknowledgement of payment", async () => {
    const one = async (doc: Record<string, unknown>) => (await readDocument(image, async () => JSON.stringify({ legible: true, rotation: 0, documents: [{ confidence: 0.9, ...doc }] }))).detections[0];
    expect(await one({ type: "acknowledgement_receipt", buyer_name: "JUAN DELA CRUZ", amount: "Php 150,000.50", document_date: "2026-11-20" })).toMatchObject({ amount: 150000.5, documentDate: "2026-11-20", buyerName: "JUAN DELA CRUZ" });
    expect(await one({ type: "acknowledgement_receipt", amount: 50000, document_date: "11/20/2026" })).toMatchObject({ amount: 50000, documentDate: null });
    expect(await one({ type: "acknowledgement_receipt", amount: "lots" })).toMatchObject({ amount: null });
    // an official receipt keeps its payment date (the OR date is worked out from it and the plate when no valid-until is printed), never an amount
    expect(await one({ type: "official_receipt", amount: 5000, document_date: "2026-11-20" })).toMatchObject({ amount: null, documentDate: "2026-11-20" });
    expect(await one({ type: "deed_of_sale", document_date: "2026-11-20" })).toMatchObject({ documentDate: null });
  });
});

describe("rotation, copy and defects", () => {
  it("keeps how far to turn the photo, original or copy, and the problems seen", async () => {
    const r = await readDocument(image, async () => JSON.stringify({ legible: true, rotation: "90", documents: [{ type: "official_receipt", confidence: 0.9, copy: "photocopy", defects: ["torn", " ", 5, "cut off"] }, { type: "government_id", confidence: 0.9, copy: "weird" }] }));
    expect(r.rotation).toBe(90);
    expect(r.detections[0]).toMatchObject({ copy: "photocopy", defects: ["torn", "cut off"] });
    expect(r.detections[1].copy).toBeNull();
  });
  it("the turn comes from where the top of the writing points", async () => {
    const turn = async (top: unknown) => (await readDocument(image, async () => JSON.stringify({ legible: true, top, rotation: 0, documents: [] }))).rotation;
    expect(await turn("up")).toBe(0);
    expect(await turn("Down")).toBe(180); // upside down: turned half way round
    expect(await turn("right")).toBe(270); // the lines run top to bottom: turned a quarter to the left
    expect(await turn("left")).toBe(90);
    expect(await turn("sideways")).toBe(0); // an odd answer falls back to the old "rotation"
  });
  it("an answer with only the old rotation still turns the photo", async () => {
    expect((await readDocument(image, async () => '{"legible":true,"rotation":180,"documents":[]}')).rotation).toBe(180);
  });
  it("a missing or odd rotation means upright", async () => {
    expect((await readDocument(image, async () => '{"legible":true,"rotation":45,"documents":[]}')).rotation).toBe(0);
  });
});

describe("reading a photo", () => {
  it("one photo can hold two documents (the OR and the CR together)", async () => {
    const r = await readDocument(image, async () => JSON.stringify({
      legible: true, notes: null,
      documents: [
        { type: "official_receipt", confidence: 0.95, plate: "WMO752", document_number: "1372-000000004417" },
        { type: "certificate_of_registration", confidence: 0.9, plate: "WMO752", owner_name: "LIM, MARIA LEONILA", motor_no: "L310542062", chassis_no: "MAJAXXMRKAFM00001" },
      ],
    }));
    expect(r.detections.map((d) => d.type)).toEqual(["official_receipt", "certificate_of_registration"]);
    expect(r.detections[1]).toMatchObject({ ownerName: "LIM, MARIA LEONILA", motorNo: "L310542062", plate: "WMO752" });
  });
  it("an unknown type becomes 'other', and numbers and blanks are tidied", async () => {
    const r = await readDocument(image, async () => '```json\n{"legible":true,"documents":[{"type":"selfie","confidence":"0.8","plate":"  ","holder_name":123}]}\n```');
    expect(r.detections[0]).toMatchObject({ type: "other", confidence: 0.8, plate: null, holderName: "123" });
  });
  it("a picture that cannot be read says so", async () => {
    const r = await readDocument(image, async () => '{"legible":false,"documents":[]}');
    expect(r).toMatchObject({ legible: false, detections: [] });
  });
  it("tries once more on a broken answer, then gives up with a message", async () => {
    let calls = 0;
    const ok = await readDocument(image, async () => (++calls === 1 ? "nope" : '{"legible":true,"documents":[{"type":"promissory_note","confidence":1}]}'));
    expect(calls).toBe(2);
    expect(ok.detections[0].type).toBe("promissory_note");
    await expect(readDocument(image, async () => "still nope")).rejects.toThrow(/could not be understood/);
  });
  it("keeps at most four documents from one photo", async () => {
    const docs = Array.from({ length: 9 }, () => ({ type: "other", confidence: 0.5 }));
    expect((await readDocument(image, async () => JSON.stringify({ legible: true, documents: docs }))).detections).toHaveLength(4);
  });
  it("tells the model what each Philippine document looks like and never to guess", () => {
    const p = readerPrompt();
    for (const word of ["Official Receipt", "Certificate of Registration", "Secretary's Certificate", "Board Resolution", "MORE THAN ONE document", "NEVER guess"]) expect(p).toContain(word);
  });
});

describe("the stand-in reader (development only)", () => {
  it("decides from the file name", () => {
    expect(fakeReading("cr-or.jpg", "ZZT1001").detections.map((d) => d.type)).toEqual(["official_receipt", "certificate_of_registration"]);
    expect(fakeReading("id-Maria_Lim.jpg", "ZZT1001").detections[0]).toMatchObject({ type: "government_id", holderName: "Maria Lim" });
    expect(fakeReading("IMG_1.jpg", "ZZT1001").detections[0].type).toBe("other");
    expect(fakeReading("blurry.jpg", "ZZT1001").legible).toBe(false);
  });
});

describe("folder names", () => {
  it("take the plate from the brackets at the end", () => {
    expect(plateOfFolderName("14 Toyota Vios (AAX-3622)")).toBe("AAX3622");
    expect(plateOfFolderName("13 Ford Escape (WMO752)")).toBe("WMO752");
    expect(plateOfFolderName("17 Mercedes Benz A 180 URBAN (NCO2801) ")).toBe("NCO2801");
    expect(plateOfFolderName("No plate here")).toBeNull();
    expect(plateOfFolderName("Car (A1)")).toBeNull();
  });
  it("still finds the plate when the name is written another way", () => {
    expect(plateOfFolderName("Mitsubishi Xpander GLS 1.5 (IAE5345) PROBLEMATIC UNIT")).toBe("IAE5345");
    expect(plateOfFolderName("NGC 8594 Mitsubishi Mirage")).toBe("NGC8594");
    expect(plateOfFolderName("2021 Toyota Rush 1.5 DAU-6444 (copy)")).toBe("DAU6444");
    expect(plateOfFolderName("21 Honda City 2020")).toBeNull(); // a year is not a plate
    expect(plateOfFolderName("ABC 1234 and XYZ 5678")).toBeNull(); // two plates: never guess
  });
});

describe("the docs sync job", () => {
  const ctx = (event: SyncContext["event"]) => ({ event, deal: { id: "deal-1" }, units: [{ plate: "AAX-3622" }, { plate: "NKF 4771" }] }) as unknown as SyncContext;
  it("links the folder of every plate of the deal, only when the AR is created", async () => {
    const linked: string[][] = [];
    const deps = { docsLink: async (plate: string, dealId: string) => { linked.push([plate, dealId]); } } as unknown as SyncDeps;
    await syncTargets.docs(ctx("confirm"), deps);
    expect(linked).toEqual([]);
    await syncTargets.docs(ctx("submit"), deps);
    expect(linked).toEqual([["AAX-3622", "deal-1"], ["NKF 4771", "deal-1"]]);
  });
  it("fails loudly when the documents folders are not set up", async () => {
    await expect(syncTargets.docs(ctx("submit"), {} as SyncDeps)).rejects.toThrow(/not set up/);
  });
});

import { mergeRepeats } from "@/lib/docs/reader";
import type { Detection } from "@/lib/docs/types";

describe("the same document listed twice in one photo", () => {
  const d = (type: Detection["type"], over: Partial<Detection> = {}): Detection => ({ type, confidence: 0.9, ...over });
  it("is one document, keeping every detail either listing had", () => {
    const merged = mergeRepeats([d("official_receipt", { plate: "WMO752" }), d("certificate_of_registration", { ownerName: "LIM, MARIA" }), d("official_receipt", { confidence: 1, holderName: "LIM, MARIA" }), d("certificate_of_registration", { motorNo: "L310" })]);
    expect(merged.map((x) => x.type)).toEqual(["official_receipt", "certificate_of_registration"]);
    expect(merged[0]).toMatchObject({ plate: "WMO752", confidence: 1, holderName: "LIM, MARIA" });
    expect(merged[1]).toMatchObject({ ownerName: "LIM, MARIA", motorNo: "L310" });
  });
  it("the same person's ID twice is one; two different people's IDs stay two", () => {
    expect(mergeRepeats([d("government_id", { holderName: "ANA LOPEZ" }), d("government_id", { holderName: "LOPEZ, ANA" })])).toHaveLength(1);
    expect(mergeRepeats([d("government_id", { holderName: "ANA LOPEZ" }), d("government_id", { holderName: "PEDRO CRUZ" })])).toHaveLength(2);
  });
  it("two 'other' pictures are never merged", () => {
    expect(mergeRepeats([d("other"), d("other")])).toHaveLength(2);
  });
});

describe("two cards of one person", () => {
  it("stay two IDs when their numbers differ, and merge when they agree or one has no number", () => {
    const id = (over: Record<string, unknown>) => ({ type: "government_id" as const, confidence: 0.9, holderName: "ALER, MARIA", ...over });
    expect(mergeRepeats([id({ idType: "Passport", documentNumber: "P1916961C" }), id({ idType: "Driver's license", documentNumber: "N26-05-070504" })])).toHaveLength(2);
    expect(mergeRepeats([id({ documentNumber: "N26-05-070504" }), id({ documentNumber: "N26 05 070504" })])).toHaveLength(1);
    expect(mergeRepeats([id({ documentNumber: "N26-05-070504" }), id({ documentNumber: null })])).toHaveLength(1);
  });
});
