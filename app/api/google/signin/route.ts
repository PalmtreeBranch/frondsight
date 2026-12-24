import { keep } from "@/lib/auth/browser.ts";
import { googleReady, toGoogle } from "@/lib/auth/google.ts";
import { ownPath } from "@/lib/auth/rules.ts";
import { websiteOf } from "@/lib/core/website.ts";

/** Leads on to Google, from the page where somebody signs in or up. A link leads here and no form, because our pages let no form lead to another site. */
export async function GET(request: Request) {
  if (!googleReady()) return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams, { address, away } = toGoogle({ next: ownPath(query.get("next")), site: websiteOf(query.get("site")) });
  await keep("away", away);
  return new Response(null, { status: 303, headers: { location: address, "cache-control": "no-store" } });
}
