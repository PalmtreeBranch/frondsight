import type { ReactNode } from "react";
import Link from "next/link";
import { count } from "@/lib/format.ts";
import { valueLabel } from "@/lib/labels.ts";
import { isTold, UNKNOWN } from "@/lib/query/attribution-math.ts";
import { SOURCE_BY, type Seen, type SourceBy, type SourceReport } from "@/lib/query/attribution.ts";
import type { New } from "@/lib/query/newcomers.ts";
import { Explain } from "./explain";
import { ui } from "./ui";

/** Why nobody knows a visit of somebody. */
export const NEVER = "A browser that blocked the script, another device, or an account from before the script.";
const total = (counts: Record<Seen, number>) => counts.visit + counts.direct + counts.told + counts.never, seen = (counts: Record<Seen, number>) => counts.visit + counts.direct;

/** What to do so that more visits are known, the same wherever it stands. */
const Helps = ({ siteId }: { siteId: string }) => <ul className={ui.bullets}>
  <li><Link className={ui.link} href={`/${siteId}/settings?tab=install`}>Send the script and the visits through your own site</Link>, so that blockers let them pass.</li>
  <li><Link className={ui.link} href={`/${siteId}/settings?tab=install`}>Say who is signed in</Link>, right after the signup and on every page. That ties the visits before it to the account.</li>
  <li>Ask visitors whether they may be recognised for longer than a day, and call <span className={ui.code}>{'frondsight("consent", true)'}</span> after a yes. Until then, whoever comes back tomorrow counts as somebody new.</li>
</ul>;

/**
 * How complete a report about sources is: of how many new accounts and customers a visit is known, and what became of the
 * others. Every number leads to its accounts. `to` is the address of that list.
 */
export function SeenBefore({ siteId, known, nouns, accounts, paying, to }: { siteId: string; known: NonNullable<SourceReport["known"]>; nouns: string; accounts: boolean; paying: boolean; to: (what: New, seen: Seen[] | null) => string }) {
  const lines = ([["signed_up", known.signups, `new ${nouns}`, accounts], ["paid", known.customers, "new customers", paying]] as const).filter(([, counts, , on]) => on && total(counts));
  if (!lines.length) return null;
  const link = (what: New, which: Seen[] | null, number: number): ReactNode => (number ? <Link className={ui.link} href={to(what, which)}>{count(number)}</Link> : count(number)), missing = lines.some(([, counts]) => seen(counts) < total(counts));
  return <div>
    <p>We know the visit behind {lines.map(([what, counts, words], i) => <span key={what}>{i > 0 && " and "}{seen(counts) === total(counts) ? <>all {link(what, null, total(counts))}</> : <>{link(what, ["visit", "direct"], seen(counts))} of {link(what, null, total(counts))}</>} {words}</span>)}.</p>
    <details><summary className={ui.link}>{missing ? "Why not all?" : "What is known of them"}</summary><div className={ui.stack} style={{ gap: 8 }}>
      {lines.map(([what, counts, words]) => <p key={what} className={ui.hint}>Of the {count(total(counts))} {words}, {[
        counts.visit > 0 && <span key="visit">{link(what, ["visit"], counts.visit)} came from somewhere we can name</span>, counts.direct > 0 && <span key="direct">{link(what, ["direct"], counts.direct)} came directly</span>,
        counts.told > 0 && <span key="told">{link(what, ["told"], counts.told)} have no visit, but their signup or a lead says where they came from</span>, counts.never > 0 && <span key="never">{link(what, ["never"], counts.never)} {counts.never === 1 ? "was" : "were"} never seen</span>,
      ].filter(Boolean).map((words, i, all) => <span key={i}>{i > 0 && (i === all.length - 1 ? " and " : ", ")}{words}</span>)}.</p>)}
      {missing && <><p className={ui.hint}>Never seen: {NEVER.charAt(0).toLowerCase() + NEVER.slice(1)} What helps:</p><Helps siteId={siteId} /></>}
    </div></details>
  </div>;
}

/** Behind "No known visit" in a table, or behind "No visit to go by" where only a visit could say it, as with the country. */
export const UnknownVisit = ({ siteId, by }: { siteId: string; by: SourceBy }) => <Explain label={`What is ${valueLabel(by, UNKNOWN).toLowerCase()}?`}>
  {isTold(by) ? <p>This was done by people of whom no visit is known.</p> : <p>The credit for these goes to no visit, so nobody can say which {SOURCE_BY[by].label.toLowerCase()} it was. Their signup or a lead told where they came from, or nothing is known of their way at all.</p>}
  <p className={ui.hint}>{isTold(by) ? NEVER : `Why a visit is missing: ${NEVER.charAt(0).toLowerCase()}${NEVER.slice(1)}`} What helps:</p>
  <Helps siteId={siteId} />
</Explain>;
