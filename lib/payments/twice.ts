/**
 * One payment that is told twice: by the shop's own server or database, and by the company that took the money. Both would count.
 * A chore looks for them once a day, and a person says which of the two counts. Nothing is ever left out by itself.
 */
import { one, sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetKept } from "../core/kept.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import { countedAll } from "../money/counted.ts";
import { ask, patiently } from "../query/ask.ts";
import { linkCustomer } from "../stripe/owner.ts";
import { storing } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { numbersIn } from "./charge.ts";
import { round, whoIs } from "./common.ts";
import { TWICE, type Provider } from "./names.ts";
import { HEARSAY, standsIn, tieCustomer } from "./owner.ts";
import { leftOut, OWN } from "./own.ts";
import { DAY, LOOKING, LOOKS, MARKS, numberIn, pairsOf, REACH, wordsOf, type Half, type Pair } from "./pairs.ts";

/** How many days the daily look goes back, how many of the shop's own payments it takes at once, and how many of the provider's may stand around them. */
const BACK = 90, STEP = 1_000, MANY = 20_000;

/** Sums by currency. A site can have several that stand side by side. */
export type Sums = Record<string, number>;
interface Told extends Half { source: string; /** What it adds to the revenue, in the currency `into`. Null for an amount that is left out. */ counts: number | null; into: string | null; /** The account is not in the reports, and neither is its money. */ excluded: boolean }
interface Mine extends Told { source: "server" | "sync"; place: string }
interface Theirs extends Told { /** Their number at the provider, as it stands in `stripe_customers`. */ customer: string | null }
type Place = [at: string, id: string];

/** The clause of the index `events_paid_own`, word for word, so that Postgres can use it. */
export const OWN_PAID = `e.source in ${OWN} and (e.revenue is not null or e.was is not null)`;
/** SQL: a person has taken this payment out by hand. The hash is the one of `mark` in lib/ingest/erase.ts. */
export const MARKED = (row: string) => `exists (select 1 from frondsight.erased x where x.site_id = ${row}.site_id and x.hash = encode(sha256(convert_to(${row}.site_id || ':payment:' || ${row}.dedupe_key, 'UTF8')), 'hex'))`;
const PAID = "e.source not in ('browser', 'server', 'sync') and e.revenue is not null";
const COLUMNS = `e.id::text, e.ts, e.source, coalesce(e.was, e.revenue)::float8 as amount, coalesce(e.was_currency, e.currency) as currency, coalesce(e.account_id, e.user_id) as who, e.account_id as account, e.revenue::float8 as counts, e.currency as into,
  exists (select 1 from frondsight.accounts a where a.site_id = e.site_id and a.id = e.account_id and a.excluded) as excluded, e.dedupe_key as key`;

async function ownPage(siteId: string, since: string | null, after: Place | null): Promise<Mine[]> {
  const rows = await ask(siteId, `select ${COLUMNS}, e.ts::text as place, e.props from frondsight.events e where e.site_id = $1 and ${OWN_PAID} and e.ts >= $2 ${after ? "and (e.ts, e.id) < ($3::timestamptz, $4::bigint)" : ""} order by e.ts desc, e.id desc limit ${STEP}`, [siteId, since ?? "-infinity", ...(after ?? [])]);
  return rows.map(({ ts, key, props, ...row }) => ({ ...row, at: ts.getTime(), words: wordsOf(key, props) }) as Mine);
}

const THEIRS = `${COLUMNS}, e.props ->> 'payment' as payment, e.props ->> 'customer' as customer, e.props ->> 'charge' as charge`;
/** A refund has a number of its own, and the shop may name that or the payment that it gives back. An order that went through Stripe has one over there as well. */
const theirsOf = (rows: Record<string, any>[]): Theirs[] => rows.map(({ ts, key, payment, account, charge, ...row }) => ({ ...row, at: ts.getTime(), account: standsIn(account, row.customer) ? null : account, words: [numberIn(row.source, key), row.source === "stripe" ? payment : numberIn(row.source, payment), charge].filter(Boolean) }) as Theirs);
/** Theirs around the times of these, as far as they are over one of these amounts. */
async function around(siteId: string, own: readonly Mine[]): Promise<Theirs[]> {
  return theirsOf(await ask(siteId, `select ${THEIRS} from frondsight.events e where e.site_id = $1 and ${PAID} and e.ts between $2 and $3 and coalesce(e.was, e.revenue)::float8 = any($4::float8[]) limit ${MANY + 1}`,
    [siteId, new Date(own.at(-1)!.at - REACH), new Date(own[0].at + REACH), [...new Set(own.map(({ amount }) => amount))]]));
}
/** Theirs with the numbers that the shop named, whenever and over what amount that was. A server can tell of a payment days later, and without the tax. */
async function named(siteId: string, own: readonly Mine[], here: ReadonlySet<string>): Promise<Theirs[]> {
  const keys = [...new Set(own.flatMap(({ words }) => words))].filter(word => !here.has(word)).flatMap(word => LOOKING.filter(provider => LOOKS[provider].test(word)).map(provider => ({ key: MARKS[provider] + word, payment: provider === "stripe" ? word : MARKS[provider] + word })));
  if (!keys.length) return [];
  // One look for each: Postgres knows nothing about how rare the number of a payment is, and for a list it reads the whole table.
  return theirsOf(await ask(siteId, `select ${THEIRS} from unnest($2::text[]) k (key) join frondsight.events e on e.site_id = $1 and e.dedupe_key = k.key and ${PAID}
    union all select ${THEIRS} from unnest($3::text[]) k (payment) cross join lateral (select * from frondsight.events t where t.site_id = $1 and t.source not in ('browser', 'server', 'sync') and t.props ->> 'payment' = k.payment and t.revenue is not null limit 5) e
    union all select ${THEIRS} from unnest($4::text[]) k (charge) cross join lateral (select * from frondsight.events t where t.site_id = $1 and t.source not in ('browser', 'server', 'sync') and t.props ->> 'charge' = k.charge and t.revenue is not null limit 5) e`, [siteId, keys.map(({ key }) => key), keys.map(({ payment }) => payment), numbersIn(...keys.map(({ payment }) => payment))]));
}

/** What a look has found. */
export interface Found {
  /** When it began, and how many days it went back. */ at: string; days: number;
  /** Payments that count twice right now, and by how much the revenue is too high for that. A refund that is there twice as well makes it less. */ payments: number; amounts: Sums;
  /** Who tells of them. */ providers: string[]; own: Mine["source"][]; /** The newest pairs, by the ids of their events. */ some: [own: string, theirs: string][];
  /** Payments that only the shop told of, although a provider was connected, and what they came to. While only the provider's count, those that nobody counts because of that. */ alone: number; aloneAmounts: Sums;
}
interface Scan extends Found {
  /** It goes through everything since the first day and takes amounts off. */ whole: boolean; since: string | null; after: Place | null;
  /** The times between which a provider told of everything it had. */ told: [from: number, to: number] | null;
  /** Payments of theirs that have found their other half, by who told of that one, and can stand around the next page once more. */ used: [id: string, at: number, by: Mine["source"]][];
}
/** How it stands, in the row of the chore. What a person says changes `said`, and whoever is at work then does not write over it. */
interface State {
  said?: string;
  /** The newest event of the moment when somebody said that they are different payments. */ apart?: string;
  /** Amounts of the shop's own that are here already are left out as well. */ off?: boolean;
  /** What is under way: taking them off, or putting everything back. */ work?: "off" | "back"; scan?: Scan; found?: Found;
  /** A provider has told of everything since the first day in the meantime, so there is more to take off. */ later?: boolean;
}
interface Row { once: boolean; told: Provider[]; reading: boolean; state: State | null }
const rowOf = (siteId: string) => one<Row>(
  `select s.own_payments = 'leave' as once, array(select 'stripe' where s.stripe_secret_enc is not null or exists (select 1 from frondsight.stripe_connections c where c.site_id = s.id) union all (select c.provider from frondsight.payment_connections c where c.site_id = s.id order by c.connected_at)) as told, exists (select 1 from frondsight.stripe_connections c where c.site_id = s.id and c.stage is not null and c.error is null union all select 1 from frondsight.payment_connections c where c.site_id = s.id and c.stage is not null and c.error is null) as reading, c.state from frondsight.sites s left join frondsight.chores c on c.site_id = s.id and c.id = '${TWICE}' where s.id = $1`, [siteId]);
/** Since when the site has payments of a provider, and until when each of them was read. Without a key a message comes at once. */
const toldOf = async (siteId: string, now: Date): Promise<Scan["told"]> => {
  const [first] = await ask<{ ts: Date }>(siteId, `select e.ts from frondsight.events e where e.site_id = $1 and ${PAID} order by e.ts limit 1`, [siteId]), read = await one<{ at: Date | null }>("select min(coalesce(ok_at, connected_at)) as at from (select ok_at, connected_at from frondsight.stripe_connections where site_id = $1 union all select ok_at, connected_at from frondsight.payment_connections where site_id = $1) c", [siteId]);
  return first ? [first.ts.getTime(), (read?.at ?? now).getTime() - DAY] : null;
};

/** Somebody said something else in the meantime. */
class Overtaken extends Error {}
/** Writes a step down together with where it stands. In one site only one of these runs at a time, and none beside a page of a provider or of a database. */
const save = (site: Site, state: State, work: (db: Queryable) => Promise<State>) => storing(site, async db => {
  const now = (await db.query(`select state from frondsight.chores where id = '${TWICE}' and site_id = $1 for update`, [site.id])).rows[0]?.state as State | undefined;
  if (!now || now.said !== state.said) throw new Overtaken();
  await db.query(`update frondsight.chores set state = $2 where id = '${TWICE}' and site_id = $1`, [site.id, JSON.stringify(await work(db))]);
}, { together: true });

/** Takes amounts off. They stand beside as they were told, and no sum adds them up any more. */
const takeOff = (db: Queryable, siteId: string, ids: string[]) => db.query(`update frondsight.events e set was = coalesce(e.was, e.revenue), was_currency = coalesce(e.was_currency, e.currency), revenue = null, currency = null where e.site_id = $1 and e.id = any($2::bigint[]) and e.source in ${OWN} and e.revenue is not null`, [siteId, ids]);
/** And puts them back, counted by the settings and the rates of now. True when there are more. */
async function putBack(db: Queryable, siteId: string): Promise<boolean> {
  const { rows } = await db.query(`select e.id::text, e.ts as at, e.was::text as amount, e.was_currency as currency, e.props ->> 'payment' as payment from frondsight.events e where e.site_id = $1 and ${OWN_PAID} and ${leftOut("e")} and not ${MARKED("e")} order by e.ts desc, e.id desc limit ${STEP} for update of e`, [siteId]);
  if (!rows.length) return false;
  const money = await countedAll(db, siteId, rows as { amount: string; currency: string; at: Date; payment: string | null }[]);
  await db.query("update frondsight.events e set revenue = t.amount, currency = t.currency, was = t.was, was_currency = t.was_currency from unnest($2::bigint[], $3::numeric[], $4::text[], $5::numeric[], $6::text[]) as t (id, amount, currency, was, was_currency) where e.site_id = $1 and e.id = t.id",
    [siteId, rows.map(row => row.id), money.map((item, i) => item?.amount ?? rows[i].amount), money.map((item, i) => item?.currency ?? rows[i].currency), money.map(item => item?.was ?? null), money.map(item => item?.wasCurrency ?? null)]);
  return rows.length === STEP;
}

/**
 * A provider that never heard who is paying has the payment under its own number of the customer, and then nobody sees which visit
 * led to it. The shop's own payment names the account. So where only the provider's count, that customer belongs to that account.
 */
async function tie(db: Queryable, siteId: string, pairs: Pair<Mine, Theirs>[]) {
  const known = new Map<string, Set<string>>();
  for (const { own, theirs: { customer, account }, sure } of pairs) if (sure && own.account && customer && account === null) known.set(customer, (known.get(customer) ?? new Set()).add(own.account));
  for (const [customer, accounts] of known) {
    const [account, another] = accounts, link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2", [siteId, customer])).rows[0];
    // Two accounts pay as one customer, or somebody else knew better in the meantime. What a visit has said of them is no more than a guess.
    if (another || account === customer || (link && link.account_id !== customer && link.made_by !== HEARSAY)) continue;
    await (whoIs(customer) ? tieCustomer : linkCustomer)(db, siteId, customer, account);
  }
}

/** Whether one of the two came after that moment. */
const since = (moment: string | undefined) => ({ own, theirs }: Pair) => !moment || BigInt(own.id) > BigInt(moment) || BigInt(theirs.id) > BigInt(moment);
/** Adds them to what there is. */
function add(sums: Sums, list: [amount: number | null, currency: string | null][]): Sums {
  const all = { ...sums };
  for (const [amount, currency] of list) if (amount !== null && currency) all[currency] = round((all[currency] ?? 0) + amount);
  return all;
}

/** One step: a page of the shop's own payments. False when nothing is left to do. */
async function step(site: Site, { state: known, once, reading }: Row, now: Date): Promise<boolean> {
  const state = known ?? {}, { scan: open, work: asked, later, ...said } = state, work = asked ?? (once && said.off && later ? "off" : undefined);
  if (work === "back") { await save(site, state, async db => (await putBack(db, site.id) ? state : { ...said, ...(later ? { later } : {}) })); return true; }
  const whole = work === "off", off = once && !!state.off, scan: Scan = open?.whole === whole ? open : {
    whole, since: whole ? null : new Date(now.getTime() - BACK * DAY).toISOString(), after: null, told: await toldOf(site.id, now), used: [], at: now.toISOString(), days: BACK, payments: 0, amounts: {}, providers: [], own: [], some: [], alone: 0, aloneAmounts: {},
  };
  let page = scan.told ? await ownPage(site.id, scan.since, scan.after) : [], more = page.length === STEP, theirs: Theirs[] = [];
  // Half of the page is half of the time, and has half as many around it. That is for a shop that sells the same thing all day long.
  while (page.length && (theirs = await around(site.id, page)).length > MANY && page.length > 1) { page = page.slice(0, page.length >> 1); more = true; }
  const others = page.length ? await named(site.id, page, new Set(theirs.flatMap(({ words }) => words))) : [], all = [...new Map([...theirs, ...others].map(item => [item.id, item])).values()];
  // The server and the database of a shop can both tell of the same payment. So each of them is held against the provider's by itself.
  const pairs = (["server", "sync"] as const).flatMap(by => pairsOf(page.filter(({ source }) => source === by), all, new Set(scan.used.flatMap(([id, , before]) => (before === by ? [id] : []))))), paired = new Set(pairs.map(({ own }) => own));
  const together = pairs.filter(since(state.apart)), here = together.filter(({ own }) => own.counts !== null), twice = here.filter(({ own, theirs }) => !own.excluded && !theirs.excluded), bought = twice.filter(({ own }) => own.amount > 0);
  const [from, to] = scan.told ?? [0, 0], alone = reading ? [] : page.filter(item => !paired.has(item) && !item.excluded && item.amount > 0 && item.at >= from && item.at < to && (!once || item.counts === null)), oldest = page.at(-1);
  const next: Scan = {
    ...scan, after: oldest ? [oldest.place, oldest.id] : scan.after, used: oldest ? [...scan.used, ...pairs.map(({ own, theirs: { id, at } }): Scan["used"][number] => [id, at, own.source])].filter(([, at]) => at <= oldest.at + REACH) : [],
    payments: scan.payments + bought.length, amounts: add(scan.amounts, twice.map(({ own }) => [own.counts, own.into])), providers: [...new Set([...scan.providers, ...twice.map(({ theirs }) => theirs.source)])], own: [...new Set([...scan.own, ...twice.map(({ own }) => own.source)])],
    some: [...scan.some, ...bought.toSorted((a, b) => b.own.at - a.own.at).map(({ own, theirs }): [string, string] => [own.id, theirs.id])].slice(0, 5), alone: scan.alone + alone.length, aloneAmounts: add(scan.aloneAmounts, alone.map(({ counts, into, amount, currency }) => (counts === null ? [amount, currency] : [counts, into]))),
  };
  await save(site, state, async db => {
    if (off && here.length) await takeOff(db, site.id, here.map(({ own }) => own.id));
    if (once) await tie(db, site.id, together);
    if (more) return { ...said, ...(work ? { work } : {}), scan: next };
    // Now that the first day is reached, the last three months are looked at anew for the page.
    if (whole) return said;
    const { whole: _, since, after, told, used, ...found } = next;
    return { ...said, found: off ? { ...found, payments: 0, amounts: {}, providers: [], own: [], some: [] } : found };
  });
  return more || whole;
}

/** Looks through the last three months, or goes on with what somebody has asked for. After `forMs` it stops, and `again` says in how many minutes to go on, as the `run` of a chore does. */
export async function lookTwice(site: Site, { now = new Date(), signal, forMs = 12_000 }: { now?: Date; signal?: AbortSignal; forMs?: number } = {}): Promise<{ again?: number }> {
  const until = performance.now() + forMs;
  if (hosted() && !(await standing(site.workspace_id)).reports) return {};
  let changed = false;
  try {
    for (;;) {
      const row = await rowOf(site.id);
      if (!row?.state) return {};
      // While everything since the first day is still being read, half of it would look as if only the shop knew.
      if (row.reading && !row.state.work) return { again: 10 };
      changed ||= !!row.state.work || row.once;
      try { if (!(await step(site, row, now))) return {}; } catch (error) { if (!(error instanceof Overtaken)) throw error; }
      if (performance.now() > until || signal?.aborted) return { again: 0 };
    }
  } finally { if (changed) forgetKept(site.id); }
}

/** Writes down what a person said and begins with it, so that a small site is right at once. A large one goes on in the background. */
async function say(site: Site, own: "count" | "leave" | null, change: Pick<State, "off" | "work" | "apart">): Promise<void> {
  await storing(site, async db => {
    if (own) await db.query("update frondsight.sites set own_payments = $2 where id = $1", [site.id, own]);
    await db.query(`insert into frondsight.chores as c (id, site_id, next_at, state) values ('${TWICE}', $1, now(), $2) on conflict (id, coalesce(site_id, '')) do update set next_at = now(), failed = 0, state = (c.state - $3::text[]) || excluded.state`,
      [site.id, JSON.stringify({ ...change, said: crypto.randomUUID() }), ["scan", "found", ...(own ? ["off", "work", "later"] : [])]]);
  });
  forgetSite(site.id); forgetKept(site.id);
  await patiently(() => lookTwice(site, { forMs: 4_000 }), 20_000).catch(error => console.error("[frondsight] looking for payments that count twice failed:", (error as Error).message));
}
/** From now on only the provider's count. With `past` the amounts that are here already and count twice are taken off, and otherwise they stay as they are. */
export const countOnce = (site: Site, past: boolean) => say(site, "leave", past ? { off: true, work: "off" } : {});
/** Everything counts again, also what was taken off. */
export const countBoth = (site: Site) => say(site, "count", { work: "back" });
/** They only look alike. Nobody is told about these again, and about later ones they are. */
export const areDifferent = async (site: Site) => say(site, null, { apart: (await one<{ id: string }>("select coalesce(max(id), 0)::text as id from frondsight.events"))!.id });
/** A provider has told of everything since the first day. Whoever is looking at this moment has passed payments that were not there yet, so it begins anew. */
export const toldAll = (siteId: string) => sql(`insert into frondsight.chores as c (id, site_id, next_at) values ('${TWICE}', $1, now())
  on conflict (id, coalesce(site_id, '')) do update set next_at = now(), failed = 0, state = (c.state - 'scan') || jsonb_build_object('said', $2::text) || case when c.state ? 'off' then '{"later": true}'::jsonb else '{}' end`, [siteId, crypto.randomUUID()]);

/** The payments of a provider were taken out. What was left out for their sake counts again, and what still counts twice after that is taken off anew. */
export const takenOut = (db: Queryable, siteId: string) => db.query(`update frondsight.chores set next_at = now(), failed = 0, state = (state - array['scan', 'found']) || jsonb_build_object('said', $2::text) || case when state ? 'off' then '{"work": "back", "later": true}'::jsonb else '{}' end where id = '${TWICE}' and site_id = $1`, [siteId, crypto.randomUUID()]);

export interface Example { at: Date; amount: number; currency: string; account: string | null; name: string; own: Mine["source"]; provider: string; theirName: string; theirAt: Date }
/** What the page shows. */
export interface Twice {
  once: boolean; /** Who tells of payments now. Without anybody, those of the shop's own count. */ told: Provider[]; /** Amounts are being taken off or put back. */ working: "off" | "back" | null; /** How many amounts of the shop's own are left out. */ out: number;
  /** Null as long as nobody has looked. */ found: Found | null; some: Example[];
}
export async function twiceOf(siteId: string): Promise<Twice> {
  const row = await rowOf(siteId), state = row?.state ?? {}, some = state.found?.some ?? [];
  const [[{ n }], events] = await Promise.all([
    row?.once || state.work ? ask<{ n: number }>(siteId, `select count(*)::int as n from frondsight.events e where e.site_id = $1 and ${OWN_PAID} and ${leftOut("e")}`, [siteId]) : [{ n: 0 }],
    some.length ? sql("select id::text, ts, name, source, account_id, coalesce(was, revenue)::float8 as amount, coalesce(was_currency, currency) as currency from frondsight.events where site_id = $1 and id = any($2::bigint[])", [siteId, some.flat()]) : [],
  ]);
  const by = new Map(events.map(event => [event.id as string, event]));
  return {
    once: row?.once ?? false, told: row?.told ?? [], working: state.later && state.work ? "off" : state.work ?? null, out: n, found: state.found ?? null,
    some: some.flatMap(([mine, other]) => { const a = by.get(mine), b = by.get(other); return a && b ? [{ at: a.ts, amount: a.amount, currency: a.currency, account: a.account_id, name: a.name, own: a.source, provider: b.source, theirName: b.name, theirAt: b.ts }] : []; }),
  };
}

/** What counts twice right now, for whoever shows revenue. Null when nothing does, or as long as nobody has looked. */
export async function doubled(siteId: string): Promise<Found | null> {
  const found = (await one<{ found: Found | null }>(`select state -> 'found' as found from frondsight.chores where id = '${TWICE}' and site_id = $1`, [siteId]))?.found;
  return found?.payments ? found : null;
}

/** The sites that are looked at. One where somebody has said something, or where payments count twice, keeps its line after the last connection is gone. The payments are still there then. */
export const TO_LOOK = `select site_id from frondsight.stripe_connections union select site_id from frondsight.payment_connections union select id from frondsight.sites where stripe_secret_enc is not null or own_payments = 'leave'
  union select site_id from frondsight.chores where id = '${TWICE}' and (state ?| array['apart', 'work'] or state #>> '{found,payments}' <> '0')`;
