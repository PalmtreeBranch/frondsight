import type { Site } from "../core/sites.ts";
import type { Viewer } from "../share/view.ts";
import { silentAccounts, silentWords, type Silent } from "../query/accounts.ts";
import { placesTold } from "../places/told.ts";
import { cleanValue, FILTER_KEYS, filtersFor, isFilterName, MOST_SIGNS, MOST_VALUES, NONE, parseName, propOf, testsOf, whyNot, type Filters, type Said, type Subject } from "../query/filters.ts";
import { fitWithout, neverSeen, type Counted } from "../query/nothing.ts";
import type { Range } from "../query/range.ts";
import { isBreakdownKey } from "../query/web.ts";
import { whom } from "../query/whom.ts";
import { segmentNamed } from "../segments.ts";
import type { Schema } from "./types.ts";

/**
 * What several reports ask for in the same words, and how it is read.
 *
 * How a report is narrowed. `narrowBy(subject)` stands among its settings, and `subject` is what it is made of, as for a page.
 * `narrowedBy(site, args, subject, viewer)` reads what was asked: `filters` go to every question, and `note` into the answer.
 * An answer that goes by accounts also says `notKnown()`, and one that came out empty `nothingFits()`.
 */
export const object = (properties: Record<string, object>, required?: string[]): Schema => ({ type: "object", properties, ...(required ? { required } : {}), additionalProperties: false });

/** The settings `filters`, with the names that this kind of report can follow, and `segment`. */
export const narrowBy = (subject: Subject) => ({ filters: {
  type: "object", additionalProperties: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "array", items: { type: "string" }, maxItems: MOST_VALUES }] },
  description: `Narrow it, for example {"channel":"Organic search","country":["SE","NO"]}. Names: ${FILTER_KEYS.filter(key => !whyNot(subject, { key, test: "is" })).join(", ")}, and account: with a property, as in account:plan. All filters have to fit, and of a list any value. .not behind a name leaves out, .has looks for a part and .hasnt for none of it, and visits also takes .least and .most. "(none)" is without a value, "/blog/*" every page below it, SE:Stockholm a region and US:Illinois:Springfield a city.${
    subject === "accounts" ? "" : " event is what happened in the visit."} reached is what somebody ever did, on whatever day: an event of list_events, or signed_up, lead, paid, renewed, refunded, trial_started, subscription_started, subscription_canceled. visits is how many visits somebody had, which is known of those who signed in or agreed.`,
}, segment: { type: "string", description: "The name or the id of a segment from list_segments: filters that somebody here gave a name. With filters beside it, both have to fit." } });

const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });
/** Whether a question is narrowed at all. */
export const asksFilters = ({ filters, segment }: Record<string, any>): boolean => (filters !== undefined && filters !== null && !(typeof filters === "object" && !Object.keys(filters).length)) || (segment !== undefined && segment !== null && segment !== "");

export interface Narrowed { filters: Filters; /** Whether there are any. */ any: boolean; /** Goes into the answer. */ note: { /** The name of the segment. */ segment?: string; filtersFollowedInPart?: Record<string, string>; /** With a filter by a region or a city: how sure that is, and whose file it is out of. */ filtersEstimated?: string; places_from?: string[] } }
/**
 * Reads the filters of a question. One that does not exist or cannot be read is refused, and so is one that the report cannot
 * follow, each with the reason. Leaving it out would answer a question nobody asked.
 */
export async function narrowedBy(site: Pick<Site, "id">, args: Record<string, any>, subject: Subject, viewer: Viewer): Promise<Narrowed> {
  let given = args.filters ?? {};
  // Over HTTP they are written one by one, as filter.channel=Email. Whoever sends all of them as text means the same.
  if (typeof given === "string") try { given = JSON.parse(given); } catch { given = null; }
  if (!given || typeof given !== "object" || Array.isArray(given)) throw new Error('filters must be an object, for example {"channel":"Email"}.');
  for (const [name, value] of Object.entries(given)) {
    if (!isFilterName(name)) throw new Error(`There is no filter called ${JSON.stringify(name.slice(0, 80))}. The keys are ${FILTER_KEYS.join(", ")}, and account: with a property. Each can end in .not, all but reached and visits in .has or .hasnt, and visits in .least or .most.`);
    const asked = parseName(name)!, values = [value].flat();
    if (values.length > MOST_VALUES) throw new Error(`${name} has ${values.length} values. ${MOST_VALUES} are the most.`);
    for (const one of values) {
      // A setting that is left empty narrows nothing, as an empty field in an address.
      if (typeof one === "string" && !one.trim()) continue;
      if (String(one).length > MOST_SIGNS) throw new Error(`A value of ${name} is longer than ${MOST_SIGNS} characters.`);
      const clean = cleanValue(asked, one);
      if (clean === undefined) throw new Error(asked.key === "visits" ? `${name} wants a whole number from 1 to 1000.` : `${name} wants a text, or a list of them. "(none)" stands for those without it.`);
      // A country that does not exist is a mistake, and not an answer of nobody.
      if (asked.key === "country" && (asked.test === "is" || asked.test === "not") && clean !== NONE && !/^[A-Z]{2}$/.test(clean)) throw new Error(`There is no country called ${JSON.stringify(clean)}. Write its two letters, such as SE.${clean.includes(",") ? ` Several are a list, or over HTTP one after the other: filter.${name}=SE&filter.${name}=NO.` : ""}`);
    }
  }
  const asked = args.segment, segment = asked === undefined || asked === null || asked === "" ? null : await segmentNamed(site.id, String(asked));
  if (asked && !segment) throw new Error(`There is no segment called ${JSON.stringify(String(asked).slice(0, 80))}. list_segments gives those there are.`);
  const { filters, left, part } = filtersFor(subject, viewer, given, segment?.filters), [first] = left, called = ({ name, segment: of }: Said) => (of ? `${name.slice(1)} of the segment` : name);
  if (first) throw new Error(`This report cannot follow ${LIST.format(left.filter(item => item.why === first.why).map(called))}. ${first.why}`);
  const tests = testsOf(filters), told = await placesTold(tests.map(({ key }) => key)), from = told?.sure ? told.credits.map(({ text, href }) => `${text} (${href})`) : [];
  return { filters: await whom(site, viewer, filters), any: tests.length > 0, note: { ...(segment ? { segment: segment.name } : {}), ...(part.length ? { filtersFollowedInPart: Object.fromEntries(part.map(item => [called(item), item.why])) } : {}), ...(told?.sure ? { filtersEstimated: told.sure } : {}), ...(from.length ? { places_from: from } : {}) } };
}

/** Of how many of those that an answer is about nobody knows what the filters ask. `noun` is what they are. */
export const unknownIn = (silent: Silent | null, noun: string): { notKnown?: string } => (silent ? { notKnown: silentWords(silent, noun) } : {});
/** The same for an answer that goes by accounts. */
export const notKnown = async (site: Site, filters: Filters) => unknownIn(await silentAccounts(site, filters), site.account_noun);

/**
 * For an answer that came out `empty`: which filter is in the way. Whoever reads a zero otherwise cannot tell a page that they
 * wrote wrong from one that nobody opened. `named` is the one event that the answer is about.
 */
export async function nothingFits(site: Site, range: Pick<Range, "from" | "to">, filters: Filters, of: Counted, empty: boolean, named?: string): Promise<{ nothingFits?: string }> {
  const tests = testsOf(filters);
  if (!empty || !tests.length) return {};
  const names = tests.find(item => item.name === "event")?.values ?? [], [{ all, without, some }, from] = await Promise.all([fitWithout(site, range, filters, of, named), names.length && of !== "accounts" ? neverSeen(site.id, names) : null]);
  if (all) return {};
  if (from) return { nothingFits: `${LIST.format(names)} ${names.length > 1 ? "come" : "comes"} from ${from} and ${names.length > 1 ? "belong" : "belongs"} to no visit. The filter reached finds everybody who ever did it.` };
  if (!without) return { nothingFits: some ? "Whichever filter is left out, nothing fits the others." : `Without filters there is nothing${of === "accounts" ? "" : " in this period"} either.` };
  if (without.name === "segment") return { nothingFits: `Without the segment it is ${without.count} ${of}${of === "accounts" ? "" : " in this period"}.` };
  const { key } = parseName(without.name)!, prop = propOf(key);
  return { nothingFits: `Without ${without.name} it is ${without.count} ${of}${of === "accounts" ? "" : " in this period"}.${isBreakdownKey(key) ? ` get_breakdown with by=${key} gives the values there are.` : prop !== null ? ` list_accounts gives the properties with their values.` : key === "reached" ? " list_events gives the names there are." : ""}` };
}
