// Tells FrondSight about visits of bots, for Next.js. It runs for bots only and sends after the page went out. It cannot know whether the page was found.
// Save it as proxy.ts beside the folder app (before Next.js 16: as middleware.ts, with a function named middleware).
// Settings of the server: FRONDSIGHT_URL, such as https://analytics.example.com, and FRONDSIGHT_BOTS_KEY.
// You have a proxy.ts? Save this one as frondsight-bots.ts, call reportBot(request, event) in yours, and let its matcher take in pages, robots.txt, llms.txt and sitemaps.
import type { NextFetchEvent, NextRequest } from "next/server";

// How many proxies stand in front of Next.js: 1 on Vercel or behind one Nginx or Caddy, 2 with Cloudflare in front of that Nginx.
// Cloudflare in front of Vercel: let Cloudflare tell us, and not this file. Vercel does not hand on the address of the visitor then.
// With none, take node-server.mjs instead: "next start" hands on what a visitor wrote into X-Forwarded-For, and the real address cannot be seen here.
const PROXIES = Number(process.env.FRONDSIGHT_PROXIES ?? 1);
const BOTS = /http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp\//i;

export function reportBot(request: NextRequest, event: NextFetchEvent) {
  const h = request.headers, ua = h.get("user-agent") ?? "", { basePath, pathname } = request.nextUrl;
  if (!BOTS.test(ua) && !h.has("signature-agent")) return;
  event.waitUntil(fetch(`${process.env.FRONDSIGHT_URL}/api/v1/crawls`, {
    method: "POST", signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${process.env.FRONDSIGHT_BOTS_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      url: `${h.get("x-forwarded-proto")?.split(",")[0] ?? "https"}://${h.get("host")}${basePath}${pathname}`, method: request.method, ua,
      ip: PROXIES > 0 ? h.get("x-forwarded-for")?.split(",").at(-PROXIES)?.trim() : null, time: new Date().toISOString(),
      signature: h.get("signature"), signatureInput: h.get("signature-input"), signatureAgent: h.get("signature-agent"),
    }),
  }).catch(() => {}));
}

export function proxy(request: NextRequest, event: NextFetchEvent) { reportBot(request, event); }

export const config = {
  matcher: [
    { source: "/((?!_next/|api/).*)", has: [{ type: "header", key: "user-agent", value: ".*(?:http|[^uU][Bb][Oo][Tt]|[^cC]u[Bb]ot|[Cc]rawl|[Ss]pider|-[Uu]ser|-[Aa]gent|meta-|external|[Pp]review|[Gg]oogle[-oO]|-[Gg]oogle|WhatsApp/).*" }] },
    { source: "/((?!_next/|api/).*)", has: [{ type: "header", key: "signature-agent" }] },
  ],
};
