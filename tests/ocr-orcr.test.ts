import { describe, expect, it } from "vitest";
import crOld from "./fixtures/ocr/cr-old.json";
import orLtms from "./fixtures/ocr/or-ltms.json";
import type { OcrLine } from "@/lib/docs/ocr/client";
import { REQUIRED } from "@/lib/docs/ocr/fields";
import { valueNear } from "@/lib/docs/ocr/labels";
import { readOrcr } from "@/lib/docs/ocr/orcr";
import { checkChassis } from "@/lib/cars/standards";

// The fixtures are the OCR lines of a real old-format CR and a real LTMS OR, with every name and number replaced (ocr/README.md).
const cr = crOld as OcrLine[];
const or = orLtms as OcrLine[];
const edit = (lines: OcrLine[], text: string, patch: Partial<OcrLine>) => lines.map((l) => (l.text === text ? { ...l, ...patch } : l));

describe("reading the CR", () => {
  it("reads the old CR", () => {
    const r = readOrcr("cr", cr);
    expect(r.layout).toBe("cr_old");
    expect(r.values).toEqual({
      documentNumber: "100000001", fileNo: "0701-00000000001", make: "FORD", series: "RANGER DBL 2.2L", yearModel: "2017", bodyType: "PICK-UP",
      fuel: "DIESEL", chassisNo: "MNCUMFF80HW000001", motorNo: "P4AT0000001", ownerName: "JUAN P DELA CRUZ",
    });
    expect(r.values.plate).toBeUndefined(); // the plate box is blank on this CR
    expect(r.unsure).toEqual([]);
  });

  it("marks a low-confidence value", () => {
    expect(readOrcr("cr", edit(cr, "MNCUMFF80HW000001", { score: 0.85 })).unsure).toContain("chassisNo");
  });

  it("keeps a value that breaks the format, marked", () => {
    const r = readOrcr("cr", edit(cr, "MNCUMFF80HW000001", { text: "MNCUMFF80HW00001" }));
    expect(r.values.chassisNo).toBe("MNCUMFF80HW00001");
    expect(r.unsure).toContain("chassisNo");
  });

  it("finds no CR values on an OR", () => {
    const r = readOrcr("cr", or);
    expect(r.layout).toBe("unknown");
    for (const f of REQUIRED.cr) expect(r.values[f]).toBeUndefined();
  });
});

describe("reading the OR", () => {
  it("reads the LTMS OR", () => {
    const r = readOrcr("or", or);
    expect(r.layout).toBe("or_ltms");
    expect(r.values).toMatchObject({
      plate: "ZZT4821", color: "COOL WHITE", yearModel: "2017", fuel: "DIESEL", ownerName: "DELA CRUZ, JUAN P",
      documentNumber: "0760-000000000001", documentDate: "2026-05-13", validUntil: "2027-05-01", fileNo: "070100000000001",
    });
    expect(r.unsure).toEqual([]);
  });

  it("finds no OR values on a CR", () => {
    const r = readOrcr("or", cr);
    expect(r.layout).toBe("unknown");
    for (const f of REQUIRED.or) expect(r.values[f]).toBeUndefined();
  });
});

describe("finding a value by its label", () => {
  const line = (text: string, y: number): OcrLine => ({ text, score: 1, x0: 60, y0: y, x1: 300, y1: y + 28 });
  it("never takes a label as a value", () => {
    const lines = [line("COMPLETE OWNERS NAME", 100), line("ENCUMBERED TO", 135)];
    expect(valueNear(lines, ["OWNER"], () => true, ["OWNER", "ENCUMBERED"])).toBeNull();
  });
  it("skips a smudge read with low confidence", () => {
    const lines = [line("ENCUMBERED TO", 100), { ...line("TV", 130), score: 0.48 }];
    expect(valueNear(lines, ["ENCUMBERED TO"], () => true, ["ENCUMBERED"])).toBeNull();
  });
  it("takes the line just below", () => {
    const lines = [line("COMPLETE OWNERS NAME", 100), line("JUAN P DELA CRUZ", 130)];
    expect(valueNear(lines, ["OWNERS NAME"], () => true, ["OWNER"])?.value).toBe("JUAN P DELA CRUZ");
  });
});

describe("the chassis number", () => {
  it("is 17 letters and digits without I, O or Q", () => {
    expect(checkChassis("MNCUMFF80HW000001")).toEqual({ ok: true, value: "MNCUMFF80HW000001" });
    expect(checkChassis("mncumff80hw 000001")).toEqual({ ok: true, value: "MNCUMFF80HW000001" });
    expect(checkChassis("JMYXTGA2WPTCO0950").ok).toBe(false);
    expect(checkChassis("MNCUMFF80HW00001").ok).toBe(false);
  });
});
