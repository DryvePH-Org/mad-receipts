import { handleBotLookup } from "@/lib/docs/bot-hannah";

/**
 * The Hannah bot looks up a car's Sale and transfer state by plate. Writes nothing.
 * Authorization: Bearer HANNAHBOT_API_TOKEN. The login session is not used (see sessionNotRequired in proxy.ts).
 * With the variable unset the route answers 503.
 */
export function GET(request: Request) {
  return handleBotLookup(request);
}
