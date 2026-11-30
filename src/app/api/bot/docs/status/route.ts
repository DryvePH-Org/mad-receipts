import { handleBotStatus } from "@/lib/docs/bot-status";

/** DocsBot asks how a car's scan stands (read only). Authorization: Bearer DOCSBOT_API_TOKEN, checked by the route: /api/bot/ is outside the session proxy. */
export function GET(request: Request) {
  return handleBotStatus(request);
}
