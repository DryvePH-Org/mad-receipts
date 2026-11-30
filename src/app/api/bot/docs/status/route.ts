import { connection } from "next/server";
import { handleBotStatus } from "@/lib/docs/bot-status";

/** DocsBot asks how a car's scan stands (read only). Authorization: Bearer DOCSBOT_API_TOKEN, checked by the route: /api/bot/ is outside the session proxy. */
export async function GET(request: Request) {
  await connection(); // answered for each request, never built ahead: the build has no database keys
  return handleBotStatus(request);
}
