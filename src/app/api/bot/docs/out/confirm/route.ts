import { handleOutConfirm } from "@/lib/docs/bot-out";

/**
 * Someone in the Sales Telegram group confirms a car's OUT documents as they are: the OUT bot calls this and MAD approves, naming who confirmed it.
 * Authorization: Bearer OUTBOT_API_TOKEN. The login session is not used (see sessionNotRequired in proxy.ts). Spec: Docs/OUTBOT_API.md.
 */
export function POST(request: Request) {
  return handleOutConfirm(request);
}
