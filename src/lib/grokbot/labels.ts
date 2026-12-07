// What a bot job is, in words staff understand, and where it is in the line.

const DOING: Record<string, string> = { docs_scan: "The bot is scanning the photos", docs_scan_out: "The OUT scanner is reading the photos", docs_scan_transfer: "The transfer scanner is reading the papers", sold_sheet_update: "The sheet grokbot is writing the SOLD INFORMATION sheet", out_result: "The OUT bot is posting the result in the Telegram group", ping: "The bot is answering a test" };
const WAITING: Record<string, string> = { docs_scan: "Waiting for the scanner", docs_scan_out: "Waiting for the OUT scanner", docs_scan_transfer: "Waiting for the transfer scanner", sold_sheet_update: "Waiting for the sheet grokbot", out_result: "Waiting for the OUT bot", ping: "Waiting for the bot" };

export const ordinal = (n: number): string => { const v = n % 100; return `${n}${v >= 11 && v <= 13 ? "th" : n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th"}`; };

export function workLabel(action: string, status: "queued" | "sent", position: number | null): string {
  if (status === "sent") return DOING[action] ?? "The bot is working";
  const base = WAITING[action] ?? "Waiting for the bot";
  return position && position > 1 ? `${base}: ${ordinal(position)} in line` : `${base}: next in line`;
}

export const BOT_NAME: Record<"scan" | "scan_out" | "scan_transfer" | "sold_sheet" | "out_bot", string> = { scan: "Scanner (IN documents)", scan_out: "OUT scanner (after the sale)", scan_transfer: "Transfer scanner (papers back from Sir Jep)", sold_sheet: "Sheet grokbot (SOLD INFORMATION)", out_bot: "OUT bot (Sales Telegram group)" };
