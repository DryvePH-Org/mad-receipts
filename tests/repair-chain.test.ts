import { describe, expect, it } from "vitest";
import { askButtons, askText, decidedText, isDue, parseAskCallback, pickNext, rejectReasonButtons, waitFor, type ChainPerson } from "@/lib/repairs/chain";

const p = (userId: string, chatId: number | null, waitMinutes = 120): ChainPerson => ({ userId, name: userId.toUpperCase(), position: 1, waitMinutes, chatId });
const chain = [p("a", 1), p("b", 2, 60), p("c", 3)];

describe("the repair approval chain", () => {
  it("asks the first person first, then the next, and goes round", () => {
    expect(pickNext(chain, null)?.userId).toBe("a");
    expect(pickNext(chain, "a")?.userId).toBe("b");
    expect(pickNext(chain, "c")?.userId).toBe("a");
  });
  it("skips someone who has not connected Telegram", () => {
    const c = [p("a", 1), p("b", null), p("c", 3)];
    expect(pickNext(c, "a")?.userId).toBe("c");
    expect(pickNext([p("a", null), p("b", null)], null)).toBeNull();
    expect(pickNext([], null)).toBeNull();
  });
  it("starts again from the top when the last person left the chain", () => {
    expect(pickNext(chain, "gone")?.userId).toBe("a");
  });
  it("waits as long as the person last asked was given", () => {
    expect(waitFor(chain, "b")).toBe(60);
    expect(waitFor(chain, "gone")).toBe(120);
    const t = new Date("2026-11-27T10:00:00Z");
    expect(isDue(t, 120, new Date("2026-11-27T11:59:00Z"))).toBe(false);
    expect(isDue(t, 120, new Date("2026-11-27T12:00:00Z"))).toBe(true);
  });
  it("does not count quiet hours (21:00 to 07:00 Manila) against the person's wait", () => {
    const asked = new Date("2026-11-27T12:50:00Z"); // 20:50 in Manila, 30 minutes to answer
    expect(isDue(asked, 30, new Date("2026-11-27T23:00:00Z"))).toBe(false); // 07:00 next day: only 10 waking minutes used
    expect(isDue(asked, 30, new Date("2026-11-27T23:20:00Z"))).toBe(true); // 07:20: 30 waking minutes
  });
  it("the message names the car and the problems, and the second ask says why it came", () => {
    const r = { plate: "NBA9058", vehicle: "TOYOTA INNOVA", problems: ["Aircon not cold", "Brake pads"], reportedBy: "Noel" };
    const first = askText(r, 1, 120, "Aaron");
    expect(first).toContain("NBA9058 · TOYOTA INNOVA");
    expect(first).toContain("• Brake pads");
    expect(first).toContain("2 hours");
    const second = askText(r, 2, 120, "Karl");
    expect(second).toContain("Still waiting");
    expect(second).not.toContain("the next person in line is asked");
  });
  it("the buttons carry the ask and read back", () => {
    const id = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
    const kb = askButtons(id, "https://x/repairs").inline_keyboard;
    const data = kb.flat().flatMap((b) => ("callback_data" in b ? [b.callback_data] : []));
    expect(data.every((d) => d.length <= 64)).toBe(true);
    expect(data.map((d) => parseAskCallback(d)?.action)).toEqual(["ok", "no"]);
    expect(parseAskCallback("ra:nope:ok")).toBeNull();
    expect(parseAskCallback(undefined)).toBeNull();
  });
  it("the decision is written under the message", () => {
    expect(decidedText("X", true, "Aaron", "")).toBe("X\n\n✅ Approved by Aaron");
    expect(decidedText("X", false, "Aaron", "too costly")).toBe("X\n\n❌ Rejected by Aaron: too costly");
  });
});

describe("rejecting in one tap", () => {
  const id = "0b9a2f1e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  it("offers the usual reasons and Other, and reads them back", () => {
    const keys = rejectReasonButtons(id).inline_keyboard.flat().map((b) => b.callback_data);
    expect(keys).toEqual([`ra:${id}:r0`, `ra:${id}:r1`, `ra:${id}:r2`, `ra:${id}:r3`, `ra:${id}:rx`]);
    expect(parseAskCallback(`ra:${id}:r0`)).toEqual({ askId: id, action: "reason", reason: "Too costly" });
    expect(parseAskCallback(`ra:${id}:rx`)).toEqual({ askId: id, action: "other" });
    expect(parseAskCallback(`ra:${id}:r9`)).toBeNull();
  });
  it("the closed ask says who decided; the display is the repairman's answer, not the Approver's", () => {
    expect(decidedText("🔧 Report", true, "Ella", "")).toBe("🔧 Report\n\n✅ Approved by Ella");
    expect(decidedText("🔧 Report", false, "Ella", "Too costly")).toContain("Rejected by Ella: Too costly");
  });
  it("asks with one Approve; an older ask's \"Approve · can display\" is a plain approve", () => {
    expect(askButtons(id, "https://x").inline_keyboard[0].map((b) => b.text)).toEqual(["✅ Approve", "❌ Reject"]);
    expect(parseAskCallback(`ra:${id}:okd`)).toEqual({ askId: id, action: "ok" });
  });
  it("tells the Approver what the repairman said about the display, or that he did not", () => {
    const r = { plate: "NAS3571", vehicle: "Mazda 3", problems: ["Flat tire"], reportedBy: "Noel" };
    expect(askText({ ...r, canDisplay: true }, 1, 60, "Ella")).toContain("While repaired: can be displayed");
    expect(askText({ ...r, canDisplay: null }, 1, 60, "Ella")).toContain("While repaired: Unstated");
  });
});
