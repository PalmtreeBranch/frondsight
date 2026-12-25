import { NextResponse, type NextRequest } from "next/server";
import { isPublic } from "./components/public/pages.ts";
import { cookieOf, renewed, SESSION } from "./lib/auth/ticket.ts";
import { SESSION_DAYS } from "./lib/billing/plans.ts";
import { publicUrl } from "./lib/core/env.ts";
import { signupOpen } from "./lib/operator.ts";

/** An address such as /% or /100%off fits no page. Left alone, Next.js answers it as if the server were broken. */
const readable = (path: string) => { try { decodeURIComponent(path); return true; } catch { return false; } };

/** Somebody opens a page, by a link, a bookmark or loading it again. What a page fetches ahead by itself can still be on its way when they sign out, and would sign them in again. */
const opens = ({ method, headers }: NextRequest) => method === "GET" && (headers.has("sec-fetch-mode") ? headers.get("sec-fetch-mode") === "navigate" : !headers.has("rsc") && !!headers.get("accept")?.includes("text/html"));

/**
 * Only scripts that carry this request's nonce may run. Names, properties and paths on these pages come from strangers, and
 * this is the second lock on the door should one of them ever reach the page as markup.
 */
export function proxy(request: NextRequest) {
  // A widget has rules of its own, and here its address is only looked at when something odd is in it. What is left of one is an empty page.
  if (request.nextUrl.pathname.startsWith("/widget/")) return readable(request.nextUrl.pathname) ? NextResponse.next() : new NextResponse(null, { status: 404 });
  const nonce = btoa(crypto.randomUUID());
  const policy = [
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'", "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  // The page that was asked for, so signing in can lead back to it.
  const search = new URLSearchParams(request.nextUrl.search);
  search.delete("_rsc");
  headers.set("x-path", request.nextUrl.pathname + (search.size ? `?${search}` : ""));
  headers.set("content-security-policy", policy);
  // A proxy that changes the host makes every form look as if it came from another site, and Next refuses it. The browser says
  // where it is, no page can make that up, and when it is the address you set, the form is ours.
  const own = publicUrl();
  if (own && headers.get("origin") === own) headers.set("x-forwarded-host", new URL(own).host);
  const response = readable(request.nextUrl.pathname) ? NextResponse.next({ request: { headers } }) : NextResponse.rewrite(new URL("/_not-found", request.url), { request: { headers } });
  response.headers.set("content-security-policy", policy);
  // Sent only when you have said that this address is served over https, so a test on plain http is never locked out.
  if (own.startsWith("https://")) response.headers.set("strict-transport-security", "max-age=15552000");
  // Whoever uses FrondSight stays signed in. It is done here because no page can set a cookie, and it asks nobody: the page looks whether the sign-in still counts.
  const fresh = opens(request) ? renewed(request.cookies.get(SESSION)?.value) : undefined;
  if (fresh) response.cookies.set(SESSION, fresh, cookieOf(request.headers, own, SESSION_DAYS * 86_400));
  // next.config.ts keeps every page out of search engines. Here a service takes that back for the few that are there to be found, once nothing is missing and strangers can sign up.
  if (isPublic(request.nextUrl.pathname) && signupOpen()) response.headers.set("x-robots-tag", "all");
  return response;
}

export const config = { matcher: ["/((?!api/|p/|internal/|widget/[^%]*$|\\.well-known/|_next/static/|_next/image/|sdk/|(?:f|f-more|f-moved|sw)\\.js$|frondsight\\.cjs$|manifest\\.webmanifest$|(?:apple-icon|badge|icon)[\\w-]*\\.(?:png|svg)$|favicon\\.ico$).*)"] };
