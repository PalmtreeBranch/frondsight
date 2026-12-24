import { sql, tx, type Queryable } from "../core/db.ts";
import { sorted, sortSpend, unsort } from "../core/rules.ts";
import { siteById } from "../core/sites.ts";
import { nameCampaign, nameCosts, numberIn, roomForNames, spread } from "../ingest/campaign.ts";
import { cleanCampaign } from "../ingest/privacy.ts";
import { ask } from "../query/ask.ts";
import { alike, platformOf, type Cost as Costs } from "./costs.ts";
import { SOURCE, TITLE } from "./save.ts";

/**
 * An ad account and the links of the ads often call the same thing by two names, and then its costs stand in one line and what
 * they brought in another. What looks alike is found here and offered. Nothing is joined before somebody says yes.
 */
export type Why = "number" | "same" | "order" | "short" | "typo" | "words" | "only";
/** Why a name is offered, for the page, after "Your costs say a, and your visits say b." */
export const WHY: Record<Why, string> = {
  number: "The visits carry the number of this campaign.", same: "Only the signs between the words differ.", order: "The words are the same in another order.",
  short: "One is the beginning of the other.", typo: "They differ by a letter or two.", words: "All words of one are in the other.", only: "These are the only visits without costs and the only costs without visits there.",
};
export interface Candidate { name: string; visitors: number; why: Why }
export interface Offer {
  kind: "source" | "campaign";
  /** What the costs say. */ says: string; /** Where the ads ran, for a campaign. */ source: string | null; numbers: string[];
  amount: number; from: string; to: string;
  /** What the visits say, the best guess first. */ visits: Candidate[];
}
export interface Names {
  offers: Offer[];
  /** Everything that costs or visits are called and the other side does not know, so that people can choose by hand. `kept` when somebody said that a name is right as it is. */
  costs: { source: string | null; name: string; amount: number; kept?: true }[]; visits: { source: string | null; name: string; visitors: number }[];
}

interface Told { words: string[]; joined: string; order: string }
const told = (name: string): Told => { const words = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean); return { words, joined: words.join(""), order: [...words].sort().join(" ") }; };
/** How many letters have to change to get from one word to the other, or more than `most`. Two letters that changed places are one. */
function changes(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(row[j - 1] + 1, last[j] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? before[j - 2] + 1 : Infinity);
    before = last; last = row;
  }
  return last[b.length];
}
/** `search-se` and `search-de` are two countries, and `spring-2025` and `spring-2026` two years. A slip of the pen is one letter in a word of six, or two in a long one. */
const slip = (a: string, b: string) => { const least = Math.min(a.length, b.length), most = least >= 9 ? 2 : least >= 6 ? 1 : 0; return most > 0 && !/\d/.test(a + b) && changes(a, b, most) <= most; };
/** What two names have in common, or null. */
export const likeness = (a: string, b: string): Exclude<Why, "number" | "only"> | null => compared(told(a), told(b));
function compared(one: Told, two: Told): Exclude<Why, "number" | "only"> | null {
  if (!one.joined || !two.joined) return null;
  if (one.joined === two.joined) return "same";
  if (one.order === two.order) return "order";
  const [short, long] = one.words.length < two.words.length ? [one.words, two.words] : [two.words, one.words];
  if (short.length === long.length) return short.every((word, i) => word === long[i] || slip(word, long[i])) ? "typo" : null;
  if (short.join("").length >= 3 && short.every((word, i) => long[i] === word)) return "short";
  return short.length >= 2 && short.every(word => long.includes(word)) ? "words" : null;
}
const RANK: Why[] = ["number", "same", "order", "short", "typo", "words", "only"], MOST = 3, COSTS = 200, VISITS = 500;

interface Cost { source: string | null; name: string | null; title: string | null; number: string | null; amount: number; from: string; to: string; /** Somebody gave this name, or said that it is right. */ kept?: boolean }
interface Visits { source: string | null; name: string | null; number: string | null; /** The link had only the number, so the visit is called what the costs are called. */ auto?: boolean; visitors: number }
/** The names that differ, from what the costs and the visits of the same days are called. `own` are the sources that keep their name. */
export function compareNames(costs: readonly Cost[], visits: readonly Visits[], own: ReadonlySet<string> = new Set()): Names {
  const add = <T extends { [key in K]: number }, K extends string>(map: Map<string, T>, key: string, entry: T, sum: K) => { const same = map.get(key); if (same) (same as Record<string, number>)[sum] += entry[sum]; else map.set(key, { ...entry }); };
  const result: Names = { offers: [], costs: [], visits: [] }, spent = new Map<string, { source: string; amount: number; from: string; to: string }>(), came = new Map<string, { source: string; visitors: number }>();
  for (const { source, amount, from, to } of costs) if (source) { add(spent, source, { source, amount, from, to }, "amount"); const all = spent.get(source)!; if (from < all.from) all.from = from; if (to > all.to) all.to = to; }
  for (const { source, visitors } of visits) if (source) add(came, source, { source, visitors }, "visitors");
  // Some visits can have the name of the costs, from a link that somebody wrote by hand. Then the many still count.
  for (const { source, amount, from, to } of spent.values()) {
    if (own.has(source)) continue;
    const mine = came.get(source)?.visitors ?? 0, others = [...came.values()].filter(other => other.source !== source && !spent.has(other.source) && alike(other.source, source) && other.visitors > mine * 10).sort((a, b) => b.visitors - a.visitors).slice(0, MOST);
    if (others.length) result.offers.push({ kind: "source", says: source, source: null, numbers: [], amount, from, to, visits: others.map(({ source, visitors }) => ({ name: source, visitors, why: "same" })) });
  }

  const paid = new Set(costs.map(({ name }) => name)), names = (auto: boolean) => new Set(visits.flatMap(visit => (!!visit.auto === auto ? visit.name ?? [] : []))), tagged = names(false), followed = names(true), alone = new Map<string, Offer>(), open = new Set<Offer>(), free = new Map<string, { source: string | null; name: string; visitors: number; numbers: Set<string> }>();
  for (const { source, name, number, amount, from, to, kept } of costs) {
    if (!name || tagged.has(name)) continue;
    const key = JSON.stringify([platformOf(source) ?? source, name]), same = alone.get(key) ?? { kind: "campaign", says: name, source, numbers: [], amount: 0, from, to, visits: [] };
    same.amount = Math.round((same.amount + amount) * 100) / 100;
    if (from < same.from) same.from = from; if (to > same.to) same.to = to;
    if (number && !same.numbers.includes(number)) same.numbers.push(number);
    if (!kept) open.add(same);
    alone.set(key, same);
  }
  for (const { source, name, number, visitors } of visits) {
    if (!name || paid.has(name)) continue;
    const key = JSON.stringify([platformOf(source) ?? source, name]), same = free.get(key) ?? { source, name, visitors: 0, numbers: new Set() };
    same.visitors += visitors; if (number) same.numbers.add(number);
    free.set(key, same);
  }
  // Every name with every other is a lot of work, so it is done for the campaigns that cost most and the names that bring most.
  const near = (offer: Offer, visit: { source: string | null }) => !offer.source || !visit.source || alike(offer.source, visit.source), all = [...free.values()].sort((a, b) => b.visitors - a.visitors), costly = [...alone.values()].sort((a, b) => b.amount - a.amount);
  const candidates = all.slice(0, VISITS).map(visit => ({ visit, told: told(visit.name) }));
  for (const offer of costly.filter(offer => open.has(offer)).slice(0, COSTS)) {
    const name = told(offer.says);
    for (const { visit, told } of candidates) {
      if (!near(offer, visit)) continue;
      const why: Why | null = offer.numbers.some(number => visit.numbers.has(number) || told.words.includes(number)) ? "number" : compared(name, told);
      if (why) offer.visits.push({ name: visit.name, visitors: visit.visitors, why });
    }
    offer.visits.sort((a, b) => RANK.indexOf(a.why) - RANK.indexOf(b.why) || b.visitors - a.visitors); offer.visits.splice(MOST);
  }
  // A link with nothing but a number, and a file without numbers: only what is left over says that they belong together.
  for (const offer of costly) {
    if (offer.visits.length || !offer.source || offer.numbers.length || !open.has(offer)) continue;
    const rest = all.filter(visit => near(offer, visit)), others = costly.filter(other => near(other, offer));
    if (rest.length === 1 && others.length === 1 && numberIn(rest[0].name)) offer.visits.push({ name: rest[0].name, visitors: rest[0].visitors, why: "only" });
  }
  result.offers.push(...costly.filter(({ visits }) => visits.length));
  result.costs = costly.filter(({ says }) => !followed.has(says)).map(offer => ({ source: offer.source, name: offer.says, amount: offer.amount, ...(open.has(offer) ? {} : { kept: true as const }) }));
  result.visits = all.map(({ source, name, visitors }) => ({ source, name, visitors }));
  return result;
}

const DAY = 86_400_000, GROUPS = 2_000;
/** What differs in the last `days`. For a page that shows the costs, and after a file was brought in. */
export async function differentNames(siteId: string, { days = 90, now = new Date() }: { days?: number; now?: Date } = {}): Promise<Names> {
  const since = new Date(now.getTime() - days * DAY), costs = await sql<Cost>(
    `select utm_source as source, utm_campaign as name, title, campaign_id as number, sum(amount) as amount, min(first_day) as "from", max(last_day) as "to" from frondsight.spend
     where site_id = $1 and last_day >= $2 group by 1, 2, 3, 4 having sum(amount) > 0 or sum(coalesce(was, 0)) > 0 order by 5 desc limit ${GROUPS}`, [siteId, since.toISOString().slice(0, 10)]);
  if (!costs.length) return { offers: [], costs: [], visits: [] };
  const byHand = await joinedNames(siteId), ids = new Set(byHand.map(({ id }) => id)), own = new Set(byHand.flatMap(({ kind, kept, says }) => (kind === "source" && kept ? says : [])));
  const visits = await ask<Visits>(siteId,
    `select utm_source as source, utm_campaign as name, campaign_id as number, auto_campaign as auto, count(distinct visitor_id)::int as visitors from frondsight.sessions
     where site_id = $1 and started_at >= $2 and started_at <= $3 and utm_source is not null group by 1, 2, 3, 4 order by 5 desc limit ${GROUPS}`, [siteId, since, now]);
  return compareNames(costs.map(cost => ({ ...cost, kept: ids.has(cost.number ?? TITLE + cost.title) })), visits, own);
}

const LATEST = 100_000;
/**
 * A sentence about channels that these costs have and the visits do not, or null. What the ads cost and what they brought stand
 * in one line only when both have the same channel. Without visits there is nothing to compare with, and nobody is told.
 */
export async function loneChannels(siteId: string, rows: readonly Pick<Costs, "channel" | "source" | "amount">[]): Promise<string | null> {
  const paid = rows.filter(row => row.amount), names = [...new Set(paid.map(row => row.channel))];
  if (!names.length) return null;
  const [found] = await ask<{ channels: string[] | null; sources: Record<string, string> | null }>(siteId, `with latest as materialized (select channel, utm_source from frondsight.sessions where site_id = $1 and started_at > now() - interval '90 days' order by started_at desc limit ${LATEST})
    select (select array_agg(distinct channel) from latest) as channels, (select jsonb_object_agg(utm_source, channel) from (select utm_source, mode() within group (order by channel) as channel from latest where utm_source = any($2::text[]) group by 1) x) as sources`, [siteId, [...new Set(paid.flatMap(row => row.source ?? []))]]);
  const lone = found?.channels ? names.filter(name => !found.channels!.includes(name)) : [];
  if (!lone.length) return null;
  const source = paid.find(row => lone.includes(row.channel) && row.source && found!.sources?.[row.source])?.source, shown = lone.slice(0, 5).map(name => `"${name}"`);
  return `None of your latest visits has the channel ${new Intl.ListFormat("en", { type: "disjunction" }).format(shown)}, so ${lone.length === 1 ? "its costs stand in a line" : "these costs stand in lines"} without visits. ${source ? `Visits from ${source} have the channel "${found!.sources![source]}".` : "Write the channel as your visits have it, or add a channel rule."}`;
}

/** Whatever changes the names: the costs follow at once, the visits step by step. `sort` says to call `applyRulesSoon` after the answer. */
async function renamed(siteId: string, ids: (db: Queryable) => Promise<string[]>): Promise<{ sort: boolean }> {
  const site = await siteById(siteId, true);
  if (!site) return { sort: false };
  const { changed, note } = await tx(async db => {
    const changed = await ids(db);
    await nameCosts(db, siteId); await sortSpend(db, siteId, site.channel_rules);
    return { changed, note: changed.length ? await unsort(db, siteId) : undefined };
  }, { slow: true });
  const other = await spread(siteId, changed), sort = (other && site.channel_rules.some(rule => rule.field === "utm_campaign")) || note?.alone === false;
  if (note && !sort) await sorted(siteId, note);
  return { sort };
}
const lock = (db: Queryable, siteId: string) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spend:${siteId}`]);
const cleaned = (name: string) => { const clean = cleanCampaign(name); if (!clean) throw new Error("Give the name that the visits have."); return clean; };

/**
 * Says no to an offer: this name is right as it is, and is not asked about again. For a source that was joined, this takes it
 * apart for good, also when something joins the sources of one platform by itself.
 */
export async function keepName(siteId: string, { kind, says, source = null }: Pick<Offer, "kind" | "says"> & { source?: string | null }): Promise<{ sort: boolean }> {
  if (kind === "source") await partNames(siteId, SOURCE + cleaned(says));
  return acceptName(siteId, { kind, says, source, name: says });
}
/**
 * Says yes to an offer, or to a name that somebody chose: from now on the costs stand under the name of the visits, those from
 * before and those that are still to come. Whoever may change the costs of the site may do this.
 */
export async function acceptName(siteId: string, { kind, says, source = null, name }: Pick<Offer, "kind" | "says"> & { source?: string | null; name: string }): Promise<{ sort: boolean }> {
  const to = cleaned(name), from = cleaned(says);
  return renamed(siteId, async db => {
    if (kind === "source") {
      await roomForNames(db, siteId, [SOURCE + from]); await lock(db, siteId);
      // Whatever goes by the old name of the new one follows it: fb is meta, and what was called fb before is too.
      await db.query("delete from frondsight.campaigns where site_id = $1 and id = $2", [siteId, SOURCE + to]);
      await db.query("update frondsight.campaigns set name = $3 where site_id = $1 and starts_with(id, $4) and name = $2", [siteId, from, to, SOURCE]);
      await nameCampaign(db, siteId, SOURCE + from, to);
      if (from !== to) await db.query("update frondsight.spend set utm_source = $3 where site_id = $1 and utm_source = $2", [siteId, from, to]);
      return [];
    }
    // The title in the ad account stays what it is, because the next file will have it again.
    const { rows } = await db.query("select distinct utm_source as source, title, campaign_id as number from frondsight.spend where site_id = $1 and utm_campaign = $2", [siteId, from]), here = rows.filter(row => !source || !row.source || alike(row.source, source));
    const ids = [...new Set(here.flatMap(row => row.number ?? []))] as string[], titles = [...new Set(here.flatMap(row => (row.number ? [] : row.title ?? [])))] as string[];
    await roomForNames(db, siteId, [...ids, ...titles.map(title => TITLE + title)]); await lock(db, siteId);
    for (const id of ids) await nameCampaign(db, siteId, id, to);
    for (const title of titles) { await nameCampaign(db, siteId, TITLE + title, to); await db.query("update frondsight.campaigns set title = $3 where site_id = $1 and id = $2", [siteId, TITLE + title, title]); }
    return ids;
  });
}

export interface Joined { kind: "source" | "campaign"; id: string; says: string; name: string; /** Nothing was joined. Somebody said that the name is right as it is. */ kept: boolean }
/** What somebody said yes or no to, or named by hand, to show it with a way back. */
export const joinedNames = async (siteId: string): Promise<Joined[]> => (await sql<{ id: string; title: string | null; name: string }>("select id, title, name from frondsight.campaigns where site_id = $1 and by_hand order by name, id", [siteId]))
  .map(({ id, title, name }) => ({ id, name, ...(id.startsWith(SOURCE) ? { kind: "source" as const, says: id.slice(SOURCE.length) } : { kind: "campaign" as const, says: title ?? id }) })).map(row => ({ ...row, kept: row.says === row.name }));
/** Takes a name back. The costs are called what the ad account calls them again. All costs under the name of a source go back with it. */
export const partNames = (siteId: string, id: string): Promise<{ sort: boolean }> => renamed(siteId, async db => {
  await lock(db, siteId);
  if (!id.startsWith(SOURCE) && !id.startsWith(TITLE)) return (await nameCampaign(db, siteId, id, null)) ? [id] : [];
  const { rows: [row] } = await db.query("delete from frondsight.campaigns where site_id = $1 and id = $2 returning name", [siteId, id]);
  if (row && id.startsWith(SOURCE)) await db.query("update frondsight.spend set utm_source = $3 where site_id = $1 and utm_source = $2", [siteId, row.name, id.slice(SOURCE.length)]);
  return [];
});
