import { handleBotTransfer } from "@/lib/docs/bot-hannah";

/**
 * The Hannah bot adds papers back from the transfer for a car, the same way TransferUploader does on the Sale and transfer tab.
 * Authorization: Bearer HANNAHBOT_API_TOKEN. The login session is not used (see sessionNotRequired in proxy.ts).
 * With the variable unset the route answers 503 and writes nothing.
 */
export function POST(request: Request) {
  return handleBotTransfer(request);
}
