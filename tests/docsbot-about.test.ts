import { describe, expect, it } from "vitest";
import { aboutChargerErrors, mergeAbout, parseAboutFields } from "@/lib/docs/bot-about";
import { EMPTY_DETAILS } from "@/lib/docs/details";

describe("About the car fields from DocsBot", () => {
  it("maps yes/no and the Electric car list, and ignores a blank", () => {
    const r = parseAboutFields({ spare_key: "YES", casa_maintained: "n", ev_type: "PH EV", owner_no: "1", battery_when: "June 2026", note: "  ", wall_charger: "Yes" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.written).toEqual(["spare_key", "casa_maintained", "battery_when", "owner_no", "ev_type", "wall_charger"]);
    expect(r.patch).toMatchObject({ spareKey: "yes", casaMaintained: "no", evType: "phev", ownerNo: "1", batteryWhen: "June 2026", wallCharger: "yes" });
    expect(r.patch.note).toBeUndefined();
    expect(aboutChargerErrors(r.patch, "")).toEqual({});
  });

  it("names the field when the value is not one the form offers", () => {
    const bad = parseAboutFields({ spare_key: "maybe", ev_type: "hybrid", owner_no: "0", battery_when: "x".repeat(61) });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.spare_key).toMatch(/yes or no/);
    expect(bad.errors.ev_type).toMatch(/PH EV/);
    expect(bad.errors.owner_no).toMatch(/1 to 30/);
    expect(bad.errors.battery_when).toMatch(/too long/);
  });

  it("refuses a charger on a car that is not electric", () => {
    const r = parseAboutFields({ wall_charger: "yes", key_card: "no" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(aboutChargerErrors(r.patch, "")).toMatchObject({ wall_charger: expect.stringMatching(/EV/), key_card: expect.any(String) });
    expect(aboutChargerErrors(r.patch, "ev")).toEqual({});
    const off = parseAboutFields({ ev_type: "No", portable_charger: "yes" });
    if (!off.ok) return;
    expect(aboutChargerErrors(off.patch, "ev").portable_charger).toMatch(/EV/);
  });

  it("replaces only the sent answers, and Electric = No clears the charger boxes the way the form does", () => {
    const existing = { ...EMPTY_DETAILS, spareKey: "yes" as const, evType: "ev" as const, isEv: true, wallCharger: "yes" as const, batteryWhen: "May 2026", ownerNo: "2" };
    const kept = mergeAbout(existing, { batteryWhen: "June 2026" });
    expect(kept).toMatchObject({ spareKey: "yes", batteryWhen: "June 2026", ownerNo: "2", evType: "ev", wallCharger: "yes", isEv: true });
    const cleared = mergeAbout(existing, { evType: "no" });
    expect(cleared.evType).toBe("");
    expect(cleared.wallCharger).toBe("");
    expect(cleared.spareKey).toBe("yes");
    expect(cleared.batteryWhen).toBe("May 2026");
  });
});
