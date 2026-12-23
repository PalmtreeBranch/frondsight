import type { Metadata } from "next";
import { headers } from "next/headers";
import { ui } from "@/components/app/ui";
import { search } from "@/lib/docs/search.ts";
import { guardedIp } from "@/lib/ingest/client.ts";
import { addressGroup, Limiter } from "@/lib/ingest/ratelimit.ts";
import { saying } from "./blocks";
import styles from "./docs.module.css";
import { wayOut } from "./frame";
import { reading } from "./reading.ts";
import { Line } from "./search";

const holder = globalThis as unknown as { __frondsightDocsAsked?: Limiter };
/** Sixty questions a minute from one address, whether somebody types or opens the page. */
export const mayAsk = (from: Headers) => (holder.__frondsightDocsAsked ??= new Limiter(60, 60)).allow(addressGroup(guardedIp(from)));

/** Search engines leave this page out: it is another way to the chapters, and not a chapter. */
export const foundMetadata: Metadata = { title: "Search the docs", description: "Everything in the documentation about a word or a question.", robots: { index: false, follow: true } };

/** Everything that was found for a question. It is asked once more here, so the address can be passed on, and nothing about it is kept. */
export async function FoundPage() {
  const { asked: said, way } = await reading(), asked = said.trim(), few = !asked || mayAsk(await headers()), found = asked && few ? search(asked, 20) : [], out = wayOut("Docs: search");
  return <article className={styles.text}>
    <header><h1>{!asked || !few ? "Search the docs" : <>{found.length ? "Found for" : "Nothing about"} “{asked}”</>}</h1></header>
    {!asked ? <p>Write a word or a question in the field. What people call it elsewhere works too, such as MRR, goals or internal traffic.</p>
      : !few ? <p>That was a lot of searches in a short time. Wait a minute, then load this page again.</p>
      : !found.length ? <p>Try another word, or <a className={saying} href={out.href}>{out.label}</a>.</p>
      : <ol className={styles.hits}>{found.map(one => <li key={one.to}><a className={ui.link} href={way(one.to)}>{one.page}{one.heading && <> <span aria-hidden="true">›</span> {one.heading}</>}</a><p><Line line={one.line} /></p></li>)}</ol>}
  </article>;
}
