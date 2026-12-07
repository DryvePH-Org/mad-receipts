import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// These endpoints authenticate inside the route, not with a session: the scheduled jobs with CRON_SECRET, the grokbot's answers with the token of the job they answer,
// Telegram's webhook with its secret header, the repairs bot with REPAIRS_BOT_TOKEN, DocsBot with DOCSBOT_API_TOKEN (POST /api/bot/docs/add only), the Hannah bot with HANNAHBOT_API_TOKEN (its three exact paths), and the OUT bot with OUTBOT_API_TOKEN (its two).
const CRON_PATHS = ["/api/sync/run", "/api/reminders/run", "/api/docs/handoff-reminders", "/api/grokbot/callback", "/api/telegram/webhook", "/api/repairs", "/api/repairs/telegram", "/api/bot/docs/add", "/api/bot/docs/car", "/api/bot/docs/transfer", "/api/bot/docs/handoff", "/api/bot/docs/out", "/api/bot/docs/out/confirm"];
// The grokbot opens a photo with a signed, short-lived link instead of a login.
const PUBLIC_PREFIXES = ["/api/docs/scan-file/"];

/** True when this path checks its own secret and must not be turned away for lack of a login. Exact paths only, except the signed photo links. */
export function sessionNotRequired(pathname: string): boolean {
  return CRON_PATHS.includes(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

// A password must never sit in a link: the address bar, the history and the server's logs all keep it. If one arrives anyway
// (an old bookmark, a form sent before the page loaded), the request is turned straight round to the same page without it.
const SECRET_PARAMS = ["password", "confirm", "pass", "passwd", "pwd"];

/** The same link without any password in it, or null when there was none. */
export function withoutSecrets(url: URL): URL | null {
  const found = [...url.searchParams.keys()].filter((k) => SECRET_PARAMS.includes(k.toLowerCase()));
  if (!found.length) return null;
  const clean = new URL(url);
  found.forEach((k) => clean.searchParams.delete(k));
  return clean;
}

// Refreshes the Supabase session cookie on every request, then:
// logged out → /login (API routes get 401); logged in on /login → /.
// This is an optimistic check only; pages and routes still verify the user.
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const clean = withoutSecrets(request.nextUrl);
  if (clean) {
    const res = NextResponse.redirect(clean, 303);
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }
  if (sessionNotRequired(pathname)) return NextResponse.next();

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
          Object.entries(headers ?? {}).forEach(([key, value]) =>
            response.headers.set(key, value),
          );
        },
      },
    },
  );

  const { data } = await supabase.auth.getClaims();
  const loggedIn = !!data?.claims;
  const onLogin = pathname === "/login";

  if (!loggedIn && !onLogin) {
    if (pathname.startsWith("/api/")) {
      return Response.json({ error: "Not logged in" }, { status: 401 });
    }
    return redirectKeepingCookies(request, response, "/login");
  }
  if (loggedIn && onLogin) {
    return redirectKeepingCookies(request, response, "/");
  }

  return response;
}

// A redirect must carry any refreshed session cookies, or the user gets logged out.
function redirectKeepingCookies(request: NextRequest, from: NextResponse, path: string) {
  const redirect = NextResponse.redirect(new URL(path, request.url));
  from.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}

export const config = {
  matcher: [
    // api/bot/ (DocsBot's photo uploads) is left out: the proxy would cut a request body over 10 MB, and that route checks its own token.
    // api/docs/file/ (every photo) and api/docs/car-state/ (the car page's check every few seconds) are left out too: both check the person themselves,
    // and the proxy's own login check would add a round trip to each of them.
    "/((?!_next/static|_next/image|favicon.ico|sw\\.js|offline\\.html|manifest\\.webmanifest|api/bot/|api/docs/file/|api/docs/car-state/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
