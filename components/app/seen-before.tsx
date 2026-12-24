import type { ReactNode } from "react";
import Link from "next/link";
import { plural } from "@/lib/core/sites.ts";
import { count } from "@/lib/format.ts";
import { valueLabel } from "@/lib/labels.ts";
import { isTold, UNKNOWN } from "@/lib/query/attribution-math.ts";
import { SEEN, SOURCE_BY, type Seen, type SourceBy, type SourceReport } from "@/lib/query/attribution.ts";
import type { New } from "@/lib/query/newcomers.ts";
import { Explain } from "./explain";
import { ui } from "./ui";

/** Why nobody knows a visit of somebody. */
export const NEVER = "A browser that blocked the script, another device, or an account from before the script.";
const total = (counts: Record<Seen, number>) => counts.visit + counts.direct + counts.told + counts.never, seen = (counts: Record<Seen, number>) => counts.visit + counts.direct;

/** What to do so that more visits are known, the same wherever it stands. `script` is the address of the page about it, and `payments` that of the page about payments, where there are some. */
interface Ways { script: string; payments?: string }
const Helps = ({ script, payments }: Ways) => <ul className={ui.bullets}>
  <li><Link className={ui.link} href={script}>Send the script and the visits through your own site</Link>, so that blockers let them pass.</li>
  {payments && <li><Link className={ui.link} href={payments}>Let every payment carry its visit</Link>. Whoever buys without an account is known by nothing else.</li>}
  <li><Link className={ui.link} href={script}>Say who is signed in</Link>, right after the signup and on every page. That ties the visits before it to the account.</li>
  <li>Ask visitors whether they may be recognised for longer than a day, and call <span className={ui.code}>{'frondsight("consent", true)'}</span> after a yes. Until then, whoever comes back tomorrow counts as somebody new.</li>
</ul>;

/** What became of those that are known in this way, for one of them and for several. */
const BECAME: Record<Seen, (one: boolean) => string> = {
  visit: () => "came from somewhere we can name", direct: () => "came directly", told: one => `${one ? "has" : "have"} no visit, but their signup or a lead says where they came from`, never: one => `${one ? "was" : "were"} never seen`,
};
/**
 * How complete a report about sources is: of how many new accounts and customers a visit is known, and what became of the
 * others. Every number leads to its accounts. `to` is the address of that list.
 */
export function SeenBefore({ script, payments, known, noun, accounts, paying, to }: Ways & { known: NonNullable<SourceReport["known"]>; noun: string; accounts: boolean; paying: boolean; to: (what: New, seen: Seen[] | null) => string }) {
  const lines = ([["signed_up", known.signups, `new ${noun}`, `new ${plural(noun)}`, accounts], ["paid", known.customers, "new customer", "new customers", paying]] as const).filter(([, counts, , , on]) => on && total(counts));
  if (!lines.length) return null;
  const link = (what: New, which: Seen[] | null, number: number): ReactNode => (number ? <Link className={ui.link} href={to(what, which)}>{count(number)}</Link> : count(number)), missing = lines.some(([, counts]) => seen(counts) < total(counts));
  return <div>
    <p>We know the visit behind {lines.map(([what, counts, one, many], i) => { const all = total(counts); return <span key={what}>{i > 0 && " and "}{seen(counts) === all ? <>{all === 1 ? "the" : "all"} {link(what, null, all)}</> : <>{link(what, ["visit", "direct"], seen(counts))} of {link(what, null, all)}</>} {all === 1 ? one : many}</span>; })}.</p>
    <details><summary className={ui.link}>{missing ? "Why not all?" : "What is known of them"}</summary><div className={ui.stack} style={{ gap: 8 }}>
      {lines.map(([what, counts, one, many]) => { const all = total(counts); return <p key={what} className={ui.hint}>{all === 1 ? "The " : `Of the ${count(all)} ${many}, `}{SEEN.filter(kind => counts[kind]).map((kind, i, kinds) => <span key={kind}>{i > 0 && (i === kinds.length - 1 ? " and " : ", ")}{link(what, [kind], counts[kind])} {all === 1 && `${one} `}{BECAME[kind](counts[kind] === 1)}</span>)}.</p>; })}
      {missing && <><p className={ui.hint}>Never seen: {NEVER.charAt(0).toLowerCase() + NEVER.slice(1)} What helps:</p><Helps script={script} payments={payments} /></>}
    </div></details>
  </div>;
}

/** Behind "No known visit" in a table, or behind "No visit to go by" where only a visit could say it, as with the country. */
export const UnknownVisit = ({ script, payments, by }: Ways & { by: SourceBy }) => <Explain label={`What is ${valueLabel(by, UNKNOWN).toLowerCase()}?`}>
  {isTold(by) ? <p>This was done by people of whom no visit is known.</p> : <p>The credit for these goes to no visit, so nobody can say which {SOURCE_BY[by].label.toLowerCase()} it was. Their signup or a lead told where they came from, or nothing is known of their way at all.</p>}
  <p className={ui.hint}>{isTold(by) ? NEVER : `Why a visit is missing: ${NEVER.charAt(0).toLowerCase()}${NEVER.slice(1)}`} What helps:</p>
  <Helps script={script} payments={payments} />
</Explain>;
