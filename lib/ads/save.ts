import { sql, type Queryable } from "../core/db.ts";
import { sorted, sortSpend, unsort } from "../core/rules.ts";
import { siteById } from "../core/sites.ts";
import { learnNames, nameCosts, roomForNames, spread, tagsOf } from "../ingest/campaign.ts";
import { ruleFor } from "../ingest/channel.ts";
import type { Doubled } from "../spend.ts";
import { storing, tally } from "../usage/meter.ts";
import { addUpCosts, alike, otherCurrency, type Cost } from "./costs.ts";
import { exchange as rates, type Exchange } from "./rates.ts";

export interface SaveOptions {
  /** These rows are all that these campaigns cost in these days, whoever else brought something for them. What is not among them any more is taken away. */
  window?: { from: string; to: string; source: string; campaigns: readonly string[] };
  /** Asked first, in the same transaction. When it says no, nothing is saved. */ only?: (db: Queryable) => Promise<boolean>;
  /** Without it, a row in another currency is refused. */ exchange?: Exchange;
}
export interface Saved {
  /** Rows that were not there before, that are different now, that were taken away, and that needed nothing. */ added: number; changed: number; removed: number; same: number;
  /** Visits got another name which a channel rule looks at. Call `applyRulesSoon` after the answer. */ sort: boolean;
  /** Sentences for whoever brought the costs. */ notes: string[];
  /** `only` said no. */ stopped?: true;
}

/**
 * What the visits call a source is kept beside the names of campaigns, as `source facebook`, and the name of a campaign without
 * a number as `title spring-launch`. A number from an ad platform has no space, so neither can be one.
 */
export const SOURCE = "source ", TITLE = "title ";
/** For questions outside of a transaction. */
export const alone: Queryable = { query: async (text, values) => { const rows = await sql(text, values); return { rows, rowCount: rows.length }; } };
export const sourceNames = async (db: Queryable, siteId: string): Promise<Map<string, string>> =>
  new Map((await db.query("select id, name from frondsight.campaigns where site_id = $1 and starts_with(id, $2)", [siteId, SOURCE])).rows.map(({ id, name }) => [id.slice(SOURCE.length), name]));

interface Row { from: string; to: string; auto: string; source: string | null; title: string | null; number: string | null; amount: number; was: number | null; wasCurrency: string | null; impressions: number | null; clicks: number | null; external: string | null }
interface Old extends Row { id: string }
const OLD = `s.id, s.first_day as "from", s.last_day as "to", s.auto_channel as auto, s.utm_source as source, s.title, s.campaign_id as number, s.amount, s.was, s.was_currency as "wasCurrency", s.impressions, s.clicks, s.external_id as external`;
const NEW = "first_day date, last_day date, channel text, auto text, source text, campaign text, title text, number text, amount numeric, was numeric, was_currency text, impressions bigint, clicks bigint, external text";
const PART = 2_000;

const rowOf = (cost: Cost, counted: Pick<Row, "amount" | "was" | "wasCurrency">): Row => ({
  from: cost.from, to: cost.to, auto: cost.auto ?? cost.channel, source: cost.source, title: cost.campaign ?? cost.campaignId ?? null, number: cost.campaignId ?? null,
  ...counted, impressions: cost.impressions ?? null, clicks: cost.clicks ?? null, external: cost.id ? `api:${cost.id}` : null,
});
type Same = Pick<Row, "from" | "to" | "auto" | "source" | "title" | "number" | "external">;
const list = <T>(map: Map<string, T[]>, key: string, entry: T) => { const all = map.get(key); if (all) all.push(entry); else map.set(key, [entry]); };
/** Finds what a row takes the place of: the same period for the same ads. Without a number on both sides, the name in the ad account has to do. A row with an id of its own replaces only itself. */
function finder<T extends Same>(olds: readonly T[]): (row: Same) => T[] {
  const own = new Map<string, T>(), numbers = new Map<string, T[]>(), titles = new Map<string, T[]>(), key = (row: Same, last: string | null) => JSON.stringify([row.from, row.to, row.auto, row.source, last]);
  for (const old of olds) {
    if (old.external) { own.set(old.external, old); continue; }
    list(titles, key(old, old.title), old);
    if (old.number) list(numbers, key(old, old.number), old);
  }
  return row => {
    if (row.external) { const old = own.get(row.external); return old ? [old] : []; }
    const named = titles.get(key(row, row.title)) ?? [];
    return row.number ? [...numbers.get(key(row, row.number)) ?? [], ...named.filter(old => !old.number)] : named;
  };
}
const facts = (row: Row) => JSON.stringify([row.from, row.to, row.auto, row.source, row.title, row.number, row.amount, row.was, row.wasCurrency, row.impressions, row.clicks]);
/** About how many bytes a cost takes, because a customer has only so much room. The name and the channel that it gets later do not count. */
const bytes = (rows: readonly Row[]) => rows.reduce((sum, row) => sum + 100 + Buffer.byteLength([row.auto, row.source, row.title, row.number, row.external].join("")), 0);

/** The names that there is room for, those of the campaigns that cost most first, and a sentence when it is not enough for all. Without a name, the costs are still right. */
async function thatFit(db: Queryable, siteId: string, titles: Map<string, string>, paid: Map<string, number>): Promise<{ titles: Map<string, string>; note?: string }> {
  const refused = async (ids: string[]) => { try { await roomForNames(db, siteId, ids); return null; } catch (error) { if ((error as { code?: string }).code) throw error; return (error as Error).message; } };
  const ids = [...titles.keys()], text = await refused(ids);
  if (!text) return { titles };
  const known = new Set((await db.query("select id from frondsight.campaigns where site_id = $1 and id = any($2)", [siteId, ids])).rows.map(row => row.id)), fresh = ids.filter(id => !known.has(id)).sort((a, b) => (paid.get(b) ?? 0) - (paid.get(a) ?? 0));
  let fits = 0, over = fresh.length;
  while (over - fits > 1) { const middle = (fits + over) >> 1; if (await refused(fresh.slice(0, middle))) over = middle; else fits = middle; }
  const named = new Set([...known, ...fresh.slice(0, fits)]), left = fresh.length - fits;
  return { titles: new Map([...titles].filter(([id]) => named.has(id))), note: `${text} All costs were saved. ${left === 1 ? "One campaign is" : `${left.toLocaleString("en")} campaigns are`} known by the number only, so visits that say only the number do not stand under the name.` };
}

/**
 * Stores costs. The same days and campaign again replace the amount, so a file can be brought in as often as you like, and two
 * ways that bring the same cost do not count twice. What is right already is not written again. A row with 0, and no times shown
 * and no clicks, takes away what was there. Costs with the numbers of the campaigns also tell what they are called, for visits
 * that know only the number.
 */
export async function saveCosts(siteId: string, rows: readonly Cost[], { window, only, exchange = rates }: SaveOptions = {}): Promise<Saved> {
  const site = await siteById(siteId, true), titles = new Map<string, string>(), paid = new Map<string, number>(), nothing: Saved = { added: 0, changed: 0, removed: 0, same: 0, sort: false, notes: [] };
  if (!site || (!rows.length && !window)) return nothing;
  // A paused campaign that cost nothing needs no name. An old account can have thousands of them.
  const none = (row: Cost) => !row.amount && !row.impressions && !row.clicks;
  for (const row of rows) if (row.campaignId && row.campaign && !none(row)) { titles.set(row.campaignId, row.campaign); paid.set(row.campaignId, (paid.get(row.campaignId) ?? 0) + row.amount); }

  const stored = await storing(site, async db => {
    if (only && !(await only(db))) return null;
    const fit = await thatFit(db, siteId, titles, paid), tags = await tagsOf(db, siteId, [...fit.titles.keys()]);
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spend:${siteId}`]);
    // What a site counts in can have changed since the file was read.
    const now = (await db.query("select currency, convert from frondsight.sites where id = $1", [siteId])).rows[0] as { currency: string; convert: boolean }, names = await sourceNames(db, siteId), known = new Map<string, Awaited<ReturnType<Exchange>>>();
    const called = (source: string | null) => (source && names.get(source)) ?? source;
    const costs = addUpCosts(rows.map(row => ({ ...row, source: called(row.source), currency: row.currency ?? site.currency }))), fresh: { row: Row; gone: boolean }[] = [];
    for (const cost of costs) {
      let counted: Pick<Row, "amount" | "was" | "wasCurrency"> = { amount: cost.amount, was: null, wasCurrency: null };
      if (cost.currency !== now.currency && cost.amount) {
        if (!now.convert) throw new Error(`These costs were not saved: ${otherCurrency(cost.currency!, now.currency)}`);
        const key = `${cost.currency} ${cost.from}`, rate = known.get(key) ?? await exchange(now, cost.currency!, cost.from, db), { amount, was, wasCurrency } = rate.of(cost.amount, "cost");
        known.set(key, rate); counted = { amount, was, wasCurrency };
      }
      fresh.push({ row: rowOf(cost, counted), gone: none(cost) });
    }

    // Everything that these rows can take the place of. Reading a day once is quicker than looking up each campaign of it.
    const periods = [...new Set(fresh.filter(({ row }) => !row.external).map(({ row }) => `${row.from} ${row.to}`))].map(period => period.split(" ")), own = fresh.flatMap(({ row }) => row.external ?? []), there: Old[] = [];
    if (periods.length) there.push(...(await db.query(`select ${OLD} from unnest($2::date[], $3::date[]) d (a, b) join frondsight.spend s on s.site_id = $1 and s.first_day = d.a and s.last_day = d.b and s.external_id is null`, [siteId, periods.map(([from]) => from), periods.map(([, to]) => to)])).rows);
    if (own.length) there.push(...(await db.query(`select ${OLD} from frondsight.spend s where s.site_id = $1 and s.external_id = any($2)`, [siteId, own])).rows);
    const find = finder(there), found = fresh.map(({ row }) => find(row)), wanted = new Map<string, number>();
    for (const olds of found) for (const { id } of olds) wanted.set(id, (wanted.get(id) ?? 0) + 1);

    const kept = new Set<string>(), old = new Map<string, Old>(), dropped = new Set<string>(), write: Row[] = [], done = { added: 0, changed: 0, removed: 0, same: 0 };
    fresh.forEach(({ row, gone }, i) => {
      const olds = found[i], only = olds.length === 1 && wanted.get(olds[0].id) === 1 ? olds[0] : null;
      if (gone) { for (const one of olds) { old.set(one.id, one); dropped.add(one.id); } return; }
      // Whoever knows less takes nothing away: a file without the numbers of the campaigns, or without the times shown.
      const next: Row = only ? { ...row, number: row.number ?? only.number, title: row.title === null || row.title === row.number ? only.title ?? row.title : row.title, impressions: row.impressions ?? only.impressions, clicks: row.clicks ?? only.clicks } : row;
      if (only && facts(only) === facts(next)) { kept.add(only.id); done.same++; return; }
      for (const one of olds) old.set(one.id, one);
      write.push(next); done[olds.length ? "changed" : "added"]++;
    });
    const replaced = new Set([...old.keys()].filter(id => !dropped.has(id)));
    if (window && window.campaigns.length) {
      const { rows: inside } = await db.query(`select ${OLD} from frondsight.spend s where s.site_id = $1 and s.first_day >= $2 and s.last_day <= $3 and s.campaign_id = any($4) and s.external_id is null`, [siteId, window.from, window.to, window.campaigns]);
      for (const one of inside as Old[]) if (alike(one.source, called(window.source)) && !kept.has(one.id) && !replaced.has(one.id)) { old.set(one.id, one); dropped.add(one.id); }
    }
    done.removed = dropped.size;

    // Everything old goes before anything new comes, or two rows of one file could take each other's place.
    if (old.size) await db.query("delete from frondsight.spend where site_id = $1 and id = any($2::uuid[])", [siteId, [...old.keys()]]);
    const learned = await learnNames(db, siteId, fit.titles, tags);
    if (write.length) {
      // What the campaigns are called here, the same way as `nameCosts` has it, which goes through all costs that a site ever had.
      const known = (await db.query("select id, title, name from frondsight.campaigns where site_id = $1 and (id = any($2) or title = any($3))", [siteId, write.flatMap(row => row.number ?? []), write.flatMap(row => row.title ?? [])])).rows as { id: string; title: string | null; name: string }[];
      const byNumber = new Map(known.map(({ id, name }) => [id, name])), byTitle = new Map<string, Set<string>>();
      for (const { title, name } of known) if (title) byTitle.set(title, (byTitle.get(title) ?? new Set()).add(name));
      const nameOf = ({ number, title }: Row) => { const same = number || !title ? undefined : byTitle.get(title); return (number ? byNumber.get(number) : same?.size === 1 ? [...same][0] : undefined) ?? title; };
      const all = write.map(row => { const campaign = nameOf(row); return { ...row, first_day: row.from, last_day: row.to, was_currency: row.wasCurrency, campaign, channel: ruleFor(site.channel_rules, { utm_source: row.source, utm_campaign: campaign }) ?? row.auto }; });
      for (let i = 0; i < all.length; i += PART) await db.query(
        `insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, utm_source, utm_campaign, title, campaign_id, amount, was, was_currency, impressions, clicks, external_id)
         select $1, first_day, last_day, channel, auto, source, campaign, title, number, amount, was, was_currency, impressions, clicks, external from jsonb_to_recordset($2::jsonb) as n (${NEW})`, [siteId, JSON.stringify(all.slice(i, i + PART))]);
    }
    const more = bytes(write) - bytes([...old.values()]);
    if (more) tally(db, new Date(), { bytes: more });
    if (learned) { await nameCosts(db, siteId); await sortSpend(db, siteId, site.channel_rules); }
    return { ...done, notes: fit.note ? [fit.note] : [], named: [...fit.titles.keys()], note: learned ? await unsort(db, siteId) : undefined };
  }, { slow: true });
  if (!stored) return { ...nothing, stopped: true };
  const { note, named, ...saved } = stored;

  // The visits, the customers and the leads can be many, so they get their names step by step.
  const renamed = await spread(siteId, named), sort = (renamed && site.channel_rules.some(rule => rule.field === "utm_campaign")) || note?.alone === false;
  if (note && !sort) await sorted(siteId, note);
  return { ...saved, sort };
}

const DAY = 86_400_000, MANY = 50_000;
/**
 * Costs that are saved already for some of the same days and the same ads, and that these rows would not replace: a sum for the
 * whole month, or the same under another name of the platform. Both would count. The largest three come back.
 */
export async function doubledBy(siteId: string, rows: readonly Cost[]): Promise<Doubled[]> {
  if (!rows.length) return [];
  const names = await sourceNames(alone, siteId);
  const mine = rows.map(row => ({ ...rowOf(row, { amount: row.amount, was: null, wasCurrency: null }), source: (row.source && names.get(row.source)) ?? row.source })), from = mine.reduce((min, row) => (row.from < min ? row.from : min), mine[0].from), to = mine.reduce((max, row) => (row.to > max ? row.to : max), mine[0].to);
  const olds = await sql<Old & { channel: string }>(`select ${OLD}, s.channel from frondsight.spend s where s.site_id = $1 and s.first_day <= $3 and s.last_day >= $2 order by s.first_day limit ${MANY}`, [siteId, from, to]);
  const find = finder(olds), replaced = new Set(mine.flatMap(row => find(row).map(({ id }) => id)));
  // By campaign, with the days that each of them has here. A campaign that rested for a week does not double what somebody else says about that week.
  type Group = Pick<Row, "auto" | "source" | "title" | "number"> & { days: Set<number> };
  const groups = new Map<string, Group>(), day = (text: string) => Date.parse(text) / DAY, fits = (a: string | null, b: string | null) => !a || !b || a === b, found = new Map<string, Doubled & { amount: number }>(), seen = new Map<string, Group[]>();
  for (const { auto, source, title, number, from, to, external } of mine) {
    // What Meta counts beside its campaigns has no name, and would look like everything.
    if (external && !title) continue;
    const key = JSON.stringify([auto, source, title, number]), group = groups.get(key) ?? { auto, source, title, number, days: new Set<number>() };
    for (let on = day(from); on <= day(to); on++) group.days.add(on);
    groups.set(key, group);
  }
  for (const old of olds) {
    if (replaced.has(old.id) || (!old.amount && !old.was)) continue;
    const key = JSON.stringify([old.channel, old.source, old.title, old.number, old.auto]);
    if (!seen.has(key)) seen.set(key, [...groups.values()].filter(row => (!row.source || !old.source || alike(row.source, old.source)) && (row.number && old.number ? row.number === old.number : fits(row.title, old.title)) && (row.auto === old.auto || !!(row.source && old.source && row.title && old.title))));
    const same = seen.get(key)!.some(({ days }) => { for (let on = day(old.from); on <= day(old.to); on++) if (days.has(on)) return true; return false; });
    if (!same) continue;
    const sum = found.get(key);
    found.set(key, { channel: old.channel, source: old.source, campaign: old.title, from: sum && sum.from < old.from ? sum.from : old.from, to: sum && sum.to > old.to ? sum.to : old.to, amount: Math.round(((sum?.amount ?? 0) + old.amount) * 100) / 100 });
  }
  return [...found.values()].sort((a, b) => b.amount - a.amount).slice(0, 3);
}
