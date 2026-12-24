import type { ReactNode } from "react";
import Link from "next/link";
import { valueLabel } from "@/lib/labels.ts";
import { nextPost } from "@/lib/next-post.ts";
import { UNKNOWN } from "@/lib/query/attribution-math.ts";
import type { SourceBy } from "@/lib/query/attribution.ts";
import { NONE } from "@/lib/query/filters.ts";
import { readLink, type WholeLink } from "@/lib/query/whole-link.ts";
import { serviceLook } from "@/lib/services.ts";
import { LineTick } from "./line-ticks";
import { ServiceMark } from "./service-mark";
import styles from "./source-name.module.css";
import { cx, ui } from "./ui";

const WORDS = { utm_source: "source", utm_medium: "medium", utm_campaign: "campaign", utm_content: "ad or link", utm_term: "term" } as const;
/** "Source x, medium social, campaign launch", or that the page was opened without any. */
export function tagWords(link: WholeLink): string {
  const said = Object.entries(WORDS).flatMap(([tag, word]) => { const value = link[tag as keyof typeof WORDS]; return value === null ? [] : [`${word} ${value}`]; }).join(", ");
  return said ? said[0].toUpperCase() + said.slice(1) : "No campaign tags";
}

/** Where a long host does not fit, it breaks before a dot and not before its last letter. */
const atDots = (words: string) => words.split(/(?=\.\p{L})/u).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));

/** The first cell of a row in a report that is split by where people came from, or by something else that `valueLabel` knows. `href` narrows the page to it. */
export function SourceName({ by, value, names, href, next, tick, children }: { by: string; value: string; /** Of saved links. */ names?: Record<string, string>; href?: string | null; /** Whether it can be drawn over time, inside of `LineTicks`. */ tick?: boolean; /** Where the link for the next post is made, in the first row of a place. */ next?: string; /** What stands behind the name. */ children?: ReactNode }) {
  const label = valueLabel(by, value, names), link = by === "whole_link" ? readLink(value) : null, words = link ? link.entry ?? "Unknown page" : label, nothing = value === NONE || value === UNKNOWN, marked = (by === "service" || by === "referrer" || by === "utm_source") && !nothing;
  return <span className={styles.name}>
    {tick && <LineTick value={value} name={label} />}
    {marked && <ServiceMark look={serviceLook(value)} />}
    <span className={styles.words}>{href ? <Link className={cx(ui.rowLink, ui.truncate)} href={href} scroll={false} title={`Narrow to ${label}`}>{atDots(words)}</Link> : <span className={cx(nothing && ui.muted, styles.still)} title={words}>{atDots(words)}</span>}{link && <small title={tagWords(link)}>{tagWords(link)}</small>}
      {next && <Link className={styles.next} href={next} aria-label={`Link for your next post on ${nextPost(by as SourceBy, value)?.name}`}>Link for your next post</Link>}</span>
    {children}
  </span>;
}

/** A number of new accounts or customers. A click lists them. */
export const Behind = ({ href, what: [one, many], where, children }: { href: string | null; /** Whom it counts, one of them and several, for whoever hears the table. */ what: [one: string, many: string]; /** "from Google" */ where: string; children: string }) => (href && children && children !== "0" ? <Link className={styles.number} href={href} aria-label={`${children} ${children === "1" ? one : many} ${where}. List them`} title="List them">{children}</Link> : <>{children}</>);
