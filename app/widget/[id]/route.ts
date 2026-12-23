import { isBusy } from "@/lib/core/gate.ts";
import { widgetPage, widgetSeen } from "@/lib/share/widget.ts";

export const dynamic = "force-dynamic";
/** Its own rules, in place of those of our pages: it may stand in any frame, and in return it may load and do nothing at all. */
const HEADERS = {
  "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors *", "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp",
};

/** A small figure of a site for its owner's own website. Whoever opens that page asks for this, so it comes out of memory. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const html = await widgetPage(id);
    // One that ended is an empty page, so nothing odd stands on somebody's website.
    if (html === null) return new Response("", { status: 404, headers: { ...HEADERS, "cache-control": "public, max-age=60" } });
    // In the settings somebody only looks at it.
    if (request.headers.get("sec-fetch-site") !== "same-origin") widgetSeen(id);
    return new Response(html, { headers: { ...HEADERS, "cache-control": `public, max-age=60, stale-while-revalidate=${html.includes('http-equiv="refresh"') ? 60 : 600}` } });
  } catch (error) {
    if (!isBusy(error)) console.error("[frondsight] a widget could not be drawn:", (error as Error).message);
    return new Response("", { status: 503, headers: { ...HEADERS, "cache-control": "no-store", "retry-after": "60" } });
  }
}
