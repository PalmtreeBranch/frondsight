import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { hosted } from "@/lib/core/env.ts";
import { releases, type Release } from "@/lib/docs/news.ts";
import { REPOSITORY } from "@/lib/repository.ts";
import { VERSION } from "@/lib/version.ts";
import { publicMetadata } from "../metadata.ts";
import { reader } from "../signed-in.ts";
import { Blocks, type Around } from "./blocks";
import styles from "./docs.module.css";
import { reading } from "./reading.ts";
import { SawNews } from "./saw-news";

/** Feed readers find the feed by this line in the head. An install of one's own has none, because a reader cannot sign in. */
const withFeed = (metadata: Metadata): Metadata => (hosted() ? { ...metadata, alternates: { ...metadata.alternates, types: { "application/atom+xml": [{ url: "/news/feed.xml", title: "What is new in FrondSight" }] } } } : metadata);
export const newsMetadata = () => withFeed(publicMetadata("/news", "What is new", "Every version of FrondSight with what it brought: new reports, new ways to connect what you have, and what was put right."));
/** Asks who reads it first, as the page does: which versions there are says which one runs. */
export const releaseMetadata = async (version: string) => { await reader(); const one = releases().find(release => release.version === version) ?? notFound(); return withFeed(publicMetadata(`/news/${version}`, `What is new in ${version}`, one.about)); };

/** Links in the list of changes are written from where that file stands. */
const FROM = "../CHANGELOG";
const Parts = ({ one, around, level }: { one: Release; around: Around; level: "h2" | "h3" }) => { const Heading = level; return one.parts.map(({ title, blocks }, i) => <section key={i}>{title && <Heading>{title}</Heading>}<Blocks blocks={blocks} around={around} about={title ?? one.version} /></section>); };
const When = ({ one }: { one: Release }) => one.day && <time dateTime={one.day}>{one.when}</time>;

export async function NewsPage() {
  const { filling, way, place } = await reading(), around = { from: FROM, filling, way, place }, service = hosted();
  return <article className={styles.news} data-arc-density="comfortable">
    <header><h1>What is new</h1>
      {service ? <p>Every version with what it brought. <a href="/news/feed.xml">The feed</a> tells a feed reader when there is another one.</p>
        : <p>This is version {VERSION}. Newer ones stand <a href={`${REPOSITORY}/blob/main/CHANGELOG.md`}>at GitHub</a>, and <a href="/docs/hosting#update">Hosting</a> says how to update.</p>}
    </header>
    <SawNews />
    {releases().map(one => <section key={one.version} className={styles.release} aria-labelledby={`v${one.version}`}>
      <div><h2 id={`v${one.version}`}><a href={`/news/${one.version}`}>{one.version}</a></h2><When one={one} /></div>
      <div className={styles.text}><Parts one={one} around={around} level="h3" /></div>
    </section>)}
  </article>;
}

export async function ReleasePage({ version }: { version: string }) {
  const { filling, way, place } = await reading(), all = releases(), at = all.findIndex(release => release.version === version), one = all[at] ?? notFound(), later = all[at - 1], earlier = all[at + 1];
  return <article className={styles.news} data-arc-density="comfortable">
    <header><p className={styles.back}><a href="/news">← What is new</a></p><h1>What is new in {one.version}</h1><p><When one={one} /></p></header>
    {!later && <SawNews />}
    <div className={styles.text}><Parts one={one} around={{ from: FROM, filling, way, place }} level="h2" />
      {(later || earlier) && <footer className={styles.foot}><nav aria-label="Other versions">
        {earlier ? <a href={`/news/${earlier.version}`}><span>Before</span> {earlier.version}</a> : <i />}
        {later && <a href={`/news/${later.version}`}><span>After</span> {later.version}</a>}
      </nav></footer>}
    </div>
  </article>;
}
