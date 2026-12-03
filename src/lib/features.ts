import type { ModuleId } from "./navigation";

// Parts of Gold Aces the owner switched off (2 Dec 2026). Each comes back with one setting in the server's .env, and its other settings
// (kept in the .env backup that deploy/trim-env.sh makes):
//   VOICE_RECEIPT=on  the "fill it by voice" panel on the receipt form (needs GROQ_API_KEY)
//   REPAIRS=on        the Repairs module, its Telegram bot and its reminders (needs REPAIRS_TELEGRAM_BOT_TOKEN and the other REPAIRS_ settings)
//   SOLD_SHEET_BOT=on Gold Aces sends the sheet grokbot the sold cars for the SOLD INFORMATION sheet (needs GROKBOT_SOLD_SHEET_WEBHOOK_URL/SECRET,
//                     GROKBOT_CALLBACK_SECRET); while it is off, staff keep that sheet by hand and Gold Aces only copies it
export type Feature = "VOICE_RECEIPT" | "REPAIRS" | "SOLD_SHEET_BOT";
type Env = Record<string, string | undefined>;

export const featureOn = (name: Feature, env: Env = process.env): boolean => (env[name] ?? "").trim().toLowerCase() === "on";

/** Modules nobody has while their switch is off, whatever their role or the Admin gave them. */
export const switchedOffModules = (env: Env = process.env): ModuleId[] => (featureOn("REPAIRS", env) ? [] : ["repairs"]);
