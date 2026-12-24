import { plural, type Site } from "../core/sites.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { ask } from "./ask.ts";
import { conditionLabel } from "./conditions.ts";
import { median } from "./funnel-math.ts";
import { beyondVisitors, type FunnelDraft } from "./funnels.ts";
import { WINDOWS } from "./windows.ts";
import type { Known } from "./known.ts";

export interface Suggestion { key: string; text: string; draft: FunnelDraft }
export interface First { account: string; name: string; at: number }

/**
 * Finds the usual order of things from the first time every account did each of them. Begins at `start` and goes from the
 * event most accounts reached to the one fewest did, as long as each comes after the one before for most of those who did
 * both. With an `end`, such as the first payment, only what usually comes before it is used, and it is the last step.
 */
export function usualOrder(rows: First[], start: string, end?: string, most = 5): { events: string[]; hours: number } {
  const first = new Map<string, Map<string, number>>();
  for (const row of rows) { const of = first.get(row.name) ?? new Map<string, number>(); of.set(row.account, row.at); first.set(row.name, of); }
  const begun = first.get(start);
  if (!begun) return { events: [], hours: 0 };
  const chain: { name: string; people: Map<string, number> }[] = [{ name: start, people: begun }];
  const least = Math.max(3, begun.size * .02), goal = end === undefined ? undefined : first.get(end);
  const leads = (people: Map<string, number>) => { let both = 0, before = 0; for (const [account, at] of goal!) { const was = people.get(account); if (was !== undefined) { both++; if (was < at) before++; } } return both >= goal!.size * .5 && before >= both * .7; };
  // Of two that equally many did, the sooner goes first. Else the way in which the database hands them over would decide, and at the same moment their names do.
  const usually = (people: Map<string, number>) => median([...people].flatMap(([account, at]) => { const from = begun.get(account); return from === undefined ? [] : at - from; })) ?? Infinity;
  const rest = [...first].filter(([name, people]) => name !== start && name !== end && people.size >= least && (!goal || leads(people))).sort((a, b) => b[1].size - a[1].size || usually(a[1]) - usually(b[1]) || (a[0] < b[0] ? -1 : 1));
  if (goal && goal.size >= least) rest.push([end!, goal]);
  for (const [name, people] of rest) {
    const last = chain[chain.length - 1].people, went = new Map<string, number>();
    let both = 0, gap = 0;
    for (const [account, at] of people) { const before = last.get(account); if (before === undefined) continue; both++; if (at >= before) { went.set(account, at); if (at - before > 2_000) gap++; } }
    // Two events sent in the same breath are one step, and one that comes in any order is not a step at all.
    if (went.size >= 3 && went.size / both >= .7 && went.size / people.size >= .5 && gap / went.size >= .5) chain.push({ name, people: went });
  }
  // The steps where the fewest are lost say the least, so they go first when there are too many.
  while (chain.length > most) {
    let flat = 1;
    for (let i = 1; i < chain.length - 1; i++) if (chain[i].people.size / chain[i - 1].people.size > chain[flat].people.size / chain[flat - 1].people.size) flat = i;
    chain.splice(flat, 1);
  }
  const finished = chain[chain.length - 1].people, spans = [...finished].map(([account, at]) => at - begun.get(account)!).filter(span => span >= 0).sort((a, b) => a - b);
  return { events: chain.map(item => item.name), hours: (spans[Math.floor(spans.length * .9)] ?? 0) / 3_600_000 };
}

const windowFor = (hours: number) => (WINDOWS.find(([length]) => length >= Math.max(24, hours)) ?? WINDOWS[WINDOWS.length - 1])[0];
const PRICES = /^\/([a-z]{2}\/)?(pricing|prices|price|plans|priser|paket|preise|tarifs|precios)\/?$/i;

/** Funnels that fit what this site records, made from its own events. Nothing is guessed that has not happened yet. */
export async function suggestFunnels(site: Site, known: Known): Promise<Suggestion[]> {
  const [hidden, all, payments] = await Promise.all([
    hiddenEvents(site.id),
    ask<First>(site.id, `
      with a as (select id, created_at from frondsight.accounts where site_id = $1 and not excluded and coalesce(created_at, first_seen_at) > now() - interval '180 days' order by coalesce(created_at, first_seen_at) desc limit 2000)
      select e.account_id as account, e.name, (extract(epoch from min(e.ts)) * 1000)::float8 as at from a join frondsight.events e on e.site_id = $1 and e.account_id = a.id
      where e.name <> '$pageview' and not starts_with(e.name, '$') and (a.created_at is null or e.ts >= a.created_at - interval '1 hour') group by 1, 2`, [site.id]),
    ask<{ name: string }>(site.id, "select name from frondsight.events where site_id = $1 and revenue > 0 and account_id is not null group by 1 order by count(distinct account_id) desc limit 50", [site.id]),
  ]);
  const rows = all.filter(row => !hidden.has(row.name)), paid = payments.find(row => !hidden.has(row.name));
  const reach = new Map<string, number>();
  // From the earliest on, so that of two things that equally many did, the one that came first is the start.
  for (const row of [...rows].sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1))) reach.set(row.name, (reach.get(row.name) ?? 0) + 1);
  const start = reach.has(site.signup_event) ? site.signup_event : [...reach].sort((a, b) => b[1] - a[1])[0]?.[0], signup = start === site.signup_event ? start : undefined;
  const called = await titles(site.id), found: Suggestion[] = [], nouns = plural(site.account_noun), label = (event: string) => conditionLabel({ event }, called).toLowerCase();
  const paying = start && paid && paid.name !== start ? usualOrder(rows, start, paid.name) : undefined, whole = !!paying && paying.events.length > 2 && paying.events.at(-1) === paid?.name;
  const { events, hours } = whole ? paying : start ? usualOrder(rows, start) : { events: [], hours: 0 };
  if (events.length > 1) found.push({
    key: "usual", text: whole ? `What most ${nouns} do on the way to their first payment, in the usual order.` : `The order in which most ${nouns} get going, worked out from what they have done so far.`,
    draft: { name: `${start === signup ? "Signup" : conditionLabel({ event: events[0] }, called)} to ${whole ? "first payment" : label(events[events.length - 1])}`, entity: "account", ordering: "sequential", window_hours: windowFor(hours), steps: events.map(event => ({ event })) },
  });
  const visited = known.pages.length > 0, prices = known.pages.find(page => PRICES.test(page));
  if (visited && signup) found.push({
    key: "signup", text: `How many visitors of the website become ${/^[aeiou]/i.test(site.account_noun) ? "an" : "a"} ${site.account_noun}.`,
    draft: { name: "Visit to signup", entity: "mixed", ordering: "sequential", window_hours: 720, steps: [{ page: "/*", label: "Visited the website" }, ...(prices ? [{ page: prices, label: "Looked at the prices" }] : []), { event: signup }] },
  });
  if (visited && paid && paid.name !== signup) found.push({
    key: "payment", text: "The whole way, from a first visit to the first payment.",
    draft: { name: "Visit to first payment", entity: "mixed", ordering: "sequential", window_hours: 2160, steps: [{ page: "/*", label: "Visited the website" }, ...(signup ? [{ event: signup }] : []), { event: paid.name }] },
  });
  // What only a server or a payment provider tells names no visitor, and a funnel that counts visitors would end there with 0.
  let other: string | undefined;
  if (visited && !signup) for (const event of known.events.filter(name => name !== start && name !== paid?.name).slice(0, 20)) if (!(await beyondVisitors(site, { entity: "visitor", steps: [{ event }] })).length) { other = event; break; }
  if (other) found.push({
    key: "goal", text: "How many visitors do the thing you count most often.",
    draft: { name: `Visit to ${label(other)}`, entity: "visitor", ordering: "sequential", window_hours: 24, steps: [{ page: "/*", label: "Visited the website" }, ...(prices ? [{ page: prices, label: "Looked at the prices" }] : []), { event: other }] },
  });
  return found;
}
