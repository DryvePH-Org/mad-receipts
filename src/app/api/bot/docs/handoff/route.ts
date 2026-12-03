import { handleBotHandoff } from "@/lib/docs/bot-hannah";

/**
 * The Hannah bot presses Handed off on a sold car's Sale and transfer tab, with the same checks as handoffAction.
 * Authorization: Bearer HANNAHBOT_API_TOKEN. The login session is not used (see sessionNotRequired in proxy.ts).
 * With the variable unset the route answers 503 and writes nothing.
 */
export function POST(request: Request) {
  return handleBotHandoff(request);
}
