import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutSecrets } from "@/proxy";

describe("passwords never stay in a link", () => {
  it("takes the password out of the login link and keeps the rest", () => {
    const clean = withoutSecrets(new URL("https://mad.dryveph.io/login?email=a%40b.ph&password=12345678"));
    expect(clean?.toString()).toBe("https://mad.dryveph.io/login?email=a%40b.ph");
    expect(withoutSecrets(new URL("https://mad.dryveph.io/x?PassWord=1&confirm=1&pwd=1"))?.search).toBe("");
  });

  it("leaves links without a password alone", () => {
    expect(withoutSecrets(new URL("https://mad.dryveph.io/cars?q=raize"))).toBeNull();
  });

  it("every form in the app says method=post or posts to a server action, so the browser never sends it as a link", () => {
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".tsx")) files.push(p); });
    walk("src");
    const bad = files.flatMap((f) => (readFileSync(f, "utf8").match(/<form\b[^>]*>/g) ?? []).filter((tag) => !/method="post"|action=\{/.test(tag)).map((tag) => `${f}: ${tag.slice(0, 60)}`));
    expect(bad).toEqual([]);
  });
});
