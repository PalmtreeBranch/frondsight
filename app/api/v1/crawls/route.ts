import { after } from "next/server";
import { json, noKey } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { ARRAY, holdBody, LINES } from "@/lib/bots/bodies.ts";
import { hurryWhenStopped, isFull, written } from "@/lib/bots/count.ts";
import { readFound } from "@/lib/bots/fetched.ts";
import { inLine } from "@/lib/bots/lines.ts";
import { takeVisits } from "@/lib/bots/take.ts";
import { hostAllowed } from "@/lib/ingest/origin.ts";
import { Limiter, limitKey } from "@/lib/ingest/ratelimit.ts";
import { standing } from "@/lib/workspace/standing.ts";

const holder = globalThis as unknown as { __frondsightCrawlLimit?: Limiter };
const limit = () => (holder.__frondsightCrawlLimit ??= new Limiter(1_200, 2_400));
const later = { "retry-after": "5" };

/**
 * Visits of bots, from the server or the network in front of a site. The answer is 200 also when no bot was among them and when
 * the month is full: whoever sends would try again for ever, and some senders switch themselves off.
 */
export async function POST(request: Request) {
  // The right to send visits of bots. With `openKey` this line becomes: const { site } = await openKey(request.headers, "bots");
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limit().allow(limitKey(site))) return json({ error: "Too many requests. Send several visits in one." }, 429, later);
  if (!(await standing(site.workspace_id)).collects) return json({ error: "This workspace has no plan, or its time is over, so nothing is taken in. An admin can choose a plan." }, 402);
  if (isFull()) return json({ error: "There is a lot going on right now. Try again in a few seconds." }, 503, later);
  const encoding = request.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && !/^(identity|gzip|x-gzip)$/.test(encoding)) return json({ error: "Send the body as it is, or packed with gzip." }, 415);
  const named = new URL(request.url).searchParams.get("site"), address = named ? URL.parse(named) : undefined;
  if (named && (!address || !/^https?:$/.test(address.protocol) || !hostAllowed(site, address.hostname))) return json({ error: "The address after ?site= does not belong to this site. Give it in full, such as https://example.com." }, 400);

  const held = await holdBody(request.body);
  if (!held) return json({ error: "The body is larger than 10 MB." }, 413);
  hurryWhenStopped();
  await readFound();
  let longer = false;
  const work = (most: number) => async () => {
    // Whoever gave up while this waited in line sends the same once more.
    if (request.signal.aborted) return json({ error: "You left before it was your turn. Nothing of the body was counted." }, 503, later);
    const taken = await takeVisits(site, held.bytes, { most, address: address?.origin });
    // It was packed so well that it looked like a small one.
    if (taken === "large" && most < LINES) { longer = true; return json({}); }
    if (taken === "large") return json({ error: "Unpacked, the body is larger than 10 MB. Send it in parts, or filter for bots before you send." }, 413);
    if (taken === "array") return json({ error: "A list in JSON may have 1 MB. Send one record a line instead, up to 10 MB." }, 413);
    if (taken === "broken") return json({ error: "The body broke off, or could not be read. Nothing of it was counted." }, 400);
    if (taken.visits) after(() => written());
    return json({ ...taken, ...(taken.left.unreadable && !address ? { hint: "Lines of an ordinary server log do not name the site. Add ?site=https://example.com to the address, with yours." } : {}) });
  };
  const answer = await inLine(held.large ? "long" : "short", site, work(held.large ? LINES : ARRAY));
  return longer ? inLine("long", site, work(LINES)) : answer;
}
