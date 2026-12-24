import { hosted } from "@/lib/core/env.ts";
import { escape, html } from "@/lib/docs/html.ts";
import { releases } from "@/lib/docs/news.ts";
import { leads } from "@/lib/docs/read.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const dynamic = "force-dynamic";
/** The last twenty versions for a feed reader. Only a service has it, because on an install of one's own the news are for whoever is signed in. */
export async function GET() {
  if (!hosted()) return new Response("Not found", { status: 404 });
  const origin = await requestOrigin(), all = releases().filter(({ day }) => day).slice(0, 20), at = (day: string) => `${day}T00:00:00Z`, lead = (to: string) => new URL(leads(to, "../CHANGELOG"), origin).href;
  const entries = all.map(({ version, day, parts }) => `  <entry>
    <title>FrondSight ${version}</title>
    <link href="${escape(`${origin}/news/${version}`)}"/>
    <id>${escape(`${origin}/news/${version}`)}</id>
    <updated>${at(day)}</updated>
    <content type="html">${escape(parts.map(({ title, blocks }) => `${title ? `<h2>${escape(title)}</h2>\n` : ""}${html(blocks, lead)}`).join("\n"))}</content>
  </entry>\n`).join("");
  return new Response(`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <title>What is new in FrondSight</title>
  <link href="${escape(`${origin}/news`)}"/>
  <link rel="self" type="application/atom+xml" href="${escape(`${origin}/news/feed.xml`)}"/>
  <id>${escape(`${origin}/news`)}</id>
  <updated>${at(all[0]?.day ?? "1970-01-01")}</updated>
  <author><name>FrondSight</name></author>
${entries}</feed>
`, { headers: { "content-type": "application/atom+xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
