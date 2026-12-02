import { describe, expect, it } from "vitest";
import { isOrcrPick, isPick, photoNoteOf, picksFor, readyToSend } from "@/lib/docs/picks";
import { TRANSFER_TAGS } from "@/lib/docs/transfer-papers";

const values = (s: Parameters<typeof picksFor>[0]) => picksFor(s).map((p) => p.value);

describe("what an uploader can say a paper is", () => {
  it("offers the IN papers", () => {
    const v = values("in");
    for (const t of ["official_receipt", "certificate_of_registration", "owner_id", "deed_closed"]) expect(v).toContain(t);
    expect(v).not.toContain("buyer_id");
    expect(v).not.toContain("acknowledgement_receipt");
  });
  it("offers the OUT papers", () => {
    expect(values("out")).toEqual(["buyer_id", "deed_to_buyer", "acknowledgement_receipt", "other"]);
  });
  it("offers the transfer papers", () => {
    expect(values("transfer")).toEqual(TRANSFER_TAGS);
  });
  it("gives every pick a label", () => {
    for (const s of ["in", "out", "transfer"] as const) for (const p of picksFor(s)) expect(p.label.length).toBeGreaterThan(1);
  });
  it("knows the OR and CR", () => {
    expect(isOrcrPick("in", "certificate_of_registration")).toBe("cr");
    expect(isOrcrPick("in", "official_receipt")).toBe("or");
    expect(isOrcrPick("transfer", "OR")).toBe("or");
    expect(isOrcrPick("transfer", "CR")).toBe("cr");
    expect(isOrcrPick("in", "owner_id")).toBeNull();
  });
  it("refuses a pick from another screen", () => {
    expect(isPick("out", "owner_id")).toBe(false);
    expect(isPick("in", "owner_id")).toBe(true);
    expect(isPick("in", "nonsense")).toBe(false);
  });
  it("sends a photo only when it is said what it is, ticked for an OR or CR, and checked", () => {
    expect(readyToSend({}, "in")).toBe(false);
    expect(readyToSend({ pick: "owner_id" }, "in")).toBe(true);
    expect(readyToSend({ pick: "certificate_of_registration" }, "in")).toBe(false);
    expect(readyToSend({ pick: "certificate_of_registration", copy: "original" }, "in")).toBe(true);
    expect(readyToSend({ pick: "owner_id", problems: ["blurry"] }, "in")).toBe(false);
    expect(readyToSend({ pick: "owner_id", problems: ["blurry"], asIs: true }, "in")).toBe(true);
    expect(readyToSend({ pick: "CR" }, "transfer")).toBe(false);
  });
  it("notes a photo uploaded as it is", () => {
    expect(photoNoteOf({ asIs: true, problems: ["blurry", "glare"] })).toBe("Uploaded as it is: blurry, glare");
    expect(photoNoteOf({ problems: ["blurry"] })).toBeNull();
    expect(photoNoteOf({ asIs: true, problems: [] })).toBeNull();
  });
});
