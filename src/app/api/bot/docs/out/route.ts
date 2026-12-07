import { handleOutStatus, handleOutUpload } from "@/lib/docs/bot-out";

/**
 * The OUT bot (Sales Telegram group): POST files the photos of a sold car's OUT documents, the same way the OUT uploader on the car page does;
 * GET says what is open on them. Authorization: Bearer OUTBOT_API_TOKEN. The login session is not used (see sessionNotRequired in proxy.ts).
 * With the variable unset the route answers 503 and writes nothing. Spec: Docs/OUTBOT_API.md.
 */
export function POST(request: Request) {
  return handleOutUpload(request);
}

export function GET(request: Request) {
  return handleOutStatus(request);
}
