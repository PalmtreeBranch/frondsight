import type { Site } from "@/lib/core/sites.ts";
import { plural } from "@/lib/core/sites.ts";
import { count, several } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import { filterWords } from "@/lib/labels.ts";
import { text, type Query } from "@/lib/page.ts";
import { allSilent, silentWords, type Silent } from "@/lib/query/accounts.ts";
import { titles } from "@/lib/event-names.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { testsOf, type Filters } from "@/lib/query/filters.ts";
import { fitWithout, neverSeen, type Counted } from "@/lib/query/nothing.ts";
import type { Range } from "@/lib/query/range.ts";
import { segmentById } from "@/lib/segments.ts";
import { LinkButton } from "./link-button";
import { cx, ui } from "./ui";

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });
/**
 * What stands where a report has nothing to show. Without filters that is `none`, such as "No leads in this period." With
 * filters it says which one is in the way and takes it away with one press.
 */
export async function NothingFits({ site, range, query, path, filters, of = "visitors", event: named, sums = false, none, silent = null, noun = of === "events" ? "event" : site.account_noun }: { site: Site; range: Range; query: Query; /** The page itself, for the way out. */ path: string; filters: Filters; /** What the page is made of. */ of?: Counted; /** The one event that it is about. */ event?: string; /** It shows days that have only totals as well. */ sums?: boolean; none: string; /** Of how many nobody knows what the filters ask, on a page that goes by accounts or by what a server says about them. */ silent?: Silent | null; /** What those are. */ noun?: string }) {
  const tests = testsOf(filters), own = tests.filter(item => !item.segment), parts = own.length + (own.length < tests.length ? 1 : 0), event = tests.find(item => item.key === "event" && item.test === "is"), names = event?.values ?? [];
  if (!tests.length) return <p className={ui.card}>{none}</p>;
  const unknown = allSilent(silent), [called, fit, from, segment] = await Promise.all([titles(site.id), fitWithout(site, range, filters, of, { named, sums }), names.length && of !== "accounts" ? neverSeen(site.id, names) : null, own.length < tests.length ? segmentById(site.id, text(query.segment)) : null]);
  const nouns = plural(site.account_noun), said = (number: number) => (of === "visitors" ? several(number, "visitor") : of === "events" ? several(number, "event") : `${count(number)} ${number === 1 ? site.account_noun : nouns}`), quoted = (name: string) => { if (name === "segment") return `the segment${segment ? ` “${segment.name}”` : ""}`; const { name: what, value } = filterWords(tests.find(item => item.name === name)!, site.account_noun, undefined, false, called); return `“${what} ${value}”`; };
  const to = (changes: Record<string, string | string[] | null>) => withQuery(path, query, { ...changes, p: null, after: null }), nobody = of === "visitors" ? "Nobody" : of === "events" ? "Nothing that happened" : `No ${site.account_noun}`, ever = range.key === "all", /* What is deleted may well have fitted. */ short = of !== "accounts" && !!site.gone_until && (ever || range.from < site.gone_until), during = of === "accounts" ? "" : short ? ` in what is kept${ever ? "" : " of this period"}` : ever ? "" : " in this period";
  if (!fit.all && from) return <div className={cx(ui.card, ui.stack)}><p>{list.format(names.map(name => eventTitle(name, called)))} {names.length > 1 ? "come" : "comes"} from {from}, so {names.length > 1 ? "they belong" : "it belongs"} to no visit.</p><div>{event!.segment ? <LinkButton variant="secondary" href={to({ segment: null })}>Take the segment away</LinkButton> : <LinkButton variant="secondary" href={to({ event: null, reached: [...new Set([...[query.reached ?? []].flat(), ...names])] })}>Show everybody who ever did it</LinkButton>}</div></div>;
  return <div className={cx(ui.card, ui.stack)}>
    <p>{unknown ? `${silentWords(silent, noun)}${fit.without && of !== "visitors" ? ` Without ${quoted(fit.without.name)} it is ${said(fit.without.count)}.` : ""}` : fit.all ? `${none} ${said(fit.all)} ${fit.all === 1 ? "fits" : "fit"} your filters.`
      : !fit.some ? (of === "accounts" ? `There are no ${nouns} yet, with or without filters.` : short ? `There is nothing${during}, with or without filters.` : ever ? `${named ? "It has not happened" : of === "events" ? "Nothing has happened" : "Nobody has come"} yet, with or without filters.` : `${named ? "It did not happen" : of === "events" ? "Nothing happened" : "Nobody came"} in this period, with or without filters. Choose a longer one to see more.`)
        : !fit.without ? `${nobody}${during} fits all of this, whichever filter is taken away.${of === "accounts" || ever ? "" : " A longer period may have more."}`
        : parts > 1 ? `${nobody}${during} fits all of this. Without ${quoted(fit.without.name)} it is ${said(fit.without.count)}.` : `${nobody}${during} fits ${quoted(fit.without.name)}. Without it there ${fit.without.count === 1 ? "is" : "are"} ${said(fit.without.count)}.`}</p>
    <div className={ui.row}>{fit.without && !fit.all ? <LinkButton variant="secondary" href={to({ [fit.without.name]: null })}>Take it away</LinkButton> : <LinkButton variant="secondary" href={to(Object.fromEntries([...own.map(item => item.name), "segment"].map(name => [name, null])))}>Clear filters</LinkButton>}</div>
  </div>;
}
