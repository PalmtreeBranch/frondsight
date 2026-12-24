import { after } from "next/server";
import { json, readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { siteById } from "@/lib/core/sites.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { providerBy } from "@/lib/payments/all.ts";
import { connection, linkOf } from "@/lib/payments/connect.ts";
import { MOST, tooLarge, tooMany, unsigned } from "@/lib/payments/door.ts";
import { hear } from "@/lib/payments/read.ts";
import { refusal, written } from "@/lib/usage/meter.ts";

/** Where Polar, Paddle and the others say that somebody paid. */
export async function POST(request: Request, { params }: { params: Promise<{ site: string; provider: string }> }) {
  const body = await readBody(request, MOST);
  if (body === null) return tooLarge();
  const { site: id, provider: name } = await params, provider = providerBy(name), message = { headers: request.headers, body };
  // Some only try whether anybody answers here. That holds nothing, and says nothing about the site.
  if (provider?.hook.greets?.(message)) return json({ ok: true });
  const site = provider ? await siteById(id) : undefined, row = site && await connection(site.id, provider!.id), link = row && linkOf(row), known = link?.secret ? provider!.verify(message, link) : null;
  if (!site || !provider || !row || !link || !known) return unsigned(request);
  const wait = tooMany(site);
  if (wait) return wait;
  // What a closed workspace misses is read with the key once it is open again.
  if (hosted() && await refusal(site, "payments")) return json({ ok: true, stored: false });
  if (hosted()) after(() => written());
  return inLine("short", site, async () => { await hear(site, provider, row, link, message, known); return json({ ok: true }); });
}
