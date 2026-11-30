import { handleBotAdd } from "@/lib/docs/bot-add";

/**
 * DocsBot adds IN document photos for a plate, the same way Add Documents does.
 * Authorization: Bearer DOCSBOT_API_TOKEN. The login session is not used (see sessionNotRequired in proxy.ts).
 * With the variable unset the route answers 503 and writes nothing.
 */
export function POST(request: Request) {
  return handleBotAdd(request);
}
