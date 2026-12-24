import { after } from "next/server";
import { json, noKey, parse, readBody } from "../api/http.ts";
import { siteForKey } from "../auth/keys.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { inLine } from "../ingest/lines.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { firstSkipped } from "../ingest/skipped.ts";
import { written } from "../usage/meter.ts";
import type { PaymentInput, PaymentsResult } from "./server.ts";

/** What the addresses for payments and for subscriptions have in common: a key, one thing or a list of them, and how the answer looks. */
export async function takeList(request: Request, name: "payments" | "subscriptions", record: (site: Site, items: PaymentInput[]) => Promise<PaymentsResult>): Promise<Response> {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.events.allow(limitKey(site))) return json({ error: `Too many requests. Send ${name} in batches of up to 100.` }, 429, { "retry-after": "5" });
  const text = await readBody(request, 1_000_000);
  if (text === null) return json({ error: "The body is larger than 1 MB." }, 413);
  if (hosted()) after(() => written());
  return inLine("short", site, async () => {
    const body = parse(text) as Record<string, unknown> | unknown[] | null | undefined;
    if (!body || typeof body !== "object") return json({ error: "The body is not valid JSON." }, 400);
    const items = Array.isArray(body) ? body : Array.isArray(body[name]) ? body[name] : [body];
    if (items.length > 100) return json({ error: `Send up to 100 ${name} at a time.` }, 400);
    if (!items.length) return json({ error: `There are no ${name} in the body.` }, 400);
    const { refused, ...result } = await record(site, items as PaymentInput[]), none = result.accepted + result.duplicates + result.erased === 0;
    const rest = firstSkipped();
    if (rest) after(rest);
    if (none && refused) return json({ error: refused }, 402);
    // Whoever sends one thing and reads nothing but "error" is told as well.
    return json(none && result.errors.length ? { error: result.errors[0].message, ...result } : result, none && result.errors.length ? 400 : 200);
  });
}
