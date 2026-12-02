import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// deploy/trim-env.sh on a made-up .env in a temporary folder: it backs the file up as it is, then keeps every setting except the AI and
// switched-off ones, with their values untouched, and never prints a value.
const SAMPLE = `# Supabase
NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co
SUPABASE_SERVICE_ROLE_KEY=secret-service-value
PROXY_NETWORK=caddy_net
GROQ_API_KEY=secret-groq-value
XAI_API_KEY=secret-xai-value
DOCS_READER=grokbot
GROKBOT_SCAN_WEBHOOK_URL=https://bot.example.test/hook
GROKBOT_CALLBACK_SECRET=secret-callback-value
ANTHROPIC_API_KEY=secret-anthropic-value
REPAIRS_TELEGRAM_BOT_TOKEN=secret-repairs-value
ELEVENLABS_API_KEY=secret-eleven-value
TELEGRAM_BOT_TOKEN=secret-telegram-value
CRON_SECRET=secret-cron-value
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n"
`;

function run(args: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "trim-env-"));
  const env = join(dir, ".env");
  writeFileSync(env, SAMPLE, { mode: 0o600 });
  const r = spawnSync("bash", ["deploy/trim-env.sh", ...args, env], { encoding: "utf8" });
  return { dir, env, r };
}

describe("trimming the server's settings", () => {
  it("backs up the file as it is, then keeps only what is still needed", () => {
    const { dir, env, r } = run();
    expect(r.status).toBe(0);
    const backups = readdirSync(dir).filter((f) => f.startsWith(".env.backup-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(dir, backups[0]), "utf8")).toBe(SAMPLE);
    const kept = readFileSync(env, "utf8");
    for (const k of ["NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co", "SUPABASE_SERVICE_ROLE_KEY=secret-service-value", "PROXY_NETWORK=caddy_net", "TELEGRAM_BOT_TOKEN=secret-telegram-value", "CRON_SECRET=secret-cron-value", "GOOGLE_PRIVATE_KEY=", "# Supabase"]) expect(kept).toContain(k);
    for (const k of ["GROQ_API_KEY", "XAI_API_KEY", "DOCS_READER", "GROKBOT_SCAN_WEBHOOK_URL", "GROKBOT_CALLBACK_SECRET", "ANTHROPIC_API_KEY", "REPAIRS_TELEGRAM_BOT_TOKEN", "ELEVENLABS_API_KEY"]) expect(kept).not.toContain(k);
    expect(statSync(env).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, backups[0])).mode & 0o777).toBe(0o600);
  });

  it("says which settings it drops, never their values", () => {
    const { r } = run();
    expect(r.stdout).toContain("GROQ_API_KEY");
    expect(r.stdout + r.stderr).not.toMatch(/secret-/);
  });

  it("changes nothing with --dry-run", () => {
    const { dir, env, r } = run(["--dry-run"]);
    expect(r.status).toBe(0);
    expect(readFileSync(env, "utf8")).toBe(SAMPLE);
    expect(readdirSync(dir).filter((f) => f.startsWith(".env.backup-"))).toHaveLength(0);
    expect(r.stdout).toContain("GROQ_API_KEY");
  });

  it("refuses a missing file", () => {
    const r = spawnSync("bash", ["deploy/trim-env.sh", "/nonexistent/.env"], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
  });
});
