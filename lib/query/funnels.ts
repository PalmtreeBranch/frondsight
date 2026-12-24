import { isUuid, Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { fromProvider } from "../payments/names.ts";
import { ask, askOne, workOut } from "./ask.ts";
import { UNKNOWN } from "./attribution-math.ts";
import { conditionLabel, conditionSql, parseCondition, type Step } from "./conditions.ts";
import { median, walk, type FunnelProgress, type FunnelRow } from "./funnel-math.ts";
import type { Silent } from "./accounts.ts";
import { besideAccount, columnOf, DIMENSIONS, eventSql, notExcluded, silentEvent, type Dimension, type Filters } from "./filters.ts";
import type { Range } from "./range.ts";

export type Entity = "account" | "user" | "visitor" | "mixed";
export interface FunnelShape { entity: Entity; ordering: "sequential" | "any"; window_hours: number; steps: Step[] }
export interface FunnelDraft extends FunnelShape { name: string }
export interface Funnel extends FunnelDraft { id: string; site_id: string; position: number; created_at: Date }

/** Below this many, one account more or less moves the rate by several points, so the interface says so. */
export const SMALL_BASE = 30;
export const MAX_STEPS = 12;
const MAX_ROWS = 1_000_000;

export const listFunnels = (siteId: string) => ask<Funnel>(siteId, "select * from frondsight.funnels where site_id = $1 order by position, created_at", [siteId]);
export const getFunnel = (siteId: string, id: string) => isUuid(id) ? askOne<Funnel>(siteId, "select * from frondsight.funnels where site_id = $1 and id = $2", [siteId, id]) : Promise.resolve(undefined);

export function parseShape(input: any, least = 2): FunnelShape {
  if (!["account", "user", "visitor", "mixed"].includes(input?.entity)) throw new Error("Choose what the funnel counts.");
  const window_hours = Math.round(Number(input.window_hours)), { steps } = input;
  if (!(window_hours >= 1 && window_hours <= 8760)) throw new Error("The time to finish must be between one hour and one year.");
  if (!Array.isArray(steps) || steps.length < least) throw new Error(least > 1 ? "A funnel needs at least two steps." : "Choose the first step.");
  if (steps.length > MAX_STEPS) throw new Error(`A funnel can have up to ${MAX_STEPS} steps.`);
  return {
    entity: input.entity, ordering: input.ordering === "any" ? "any" : "sequential", window_hours,
    steps: steps.map((step: Step, i) => {
      const label = typeof step?.label === "string" ? step.label.trim().slice(0, 60) : "";
      try { return { ...parseCondition(step), ...(label ? { label } : {}) }; } catch (error) { throw new Error(`Step ${i + 1}: ${(error as Error).message}`); }
    }),
  };
}

export function parseFunnel(input: any): FunnelDraft {
  const name = String(input?.name ?? "").trim().slice(0, 80);
  if (!name) throw new Error("Give the funnel a name.");
  return { name, ...parseShape(input) };
}

export const stepLabel = (step: Step) => step.label || conditionLabel(step);
/** What one of those who go through a funnel is called. */
export const entityNoun = (site: Pick<Site, "account_noun">, { entity }: Pick<FunnelShape, "entity">) => (entity === "account" ? site.account_noun : entity === "user" ? "user" : "visitor");

const ENTITY_SQL: Record<Entity, string> = {
  account: "e.account_id", user: "e.user_id", visitor: "e.visitor_id",
  mixed: "coalesce('a:' || e.account_id, 'v:' || e.visitor_id)",
};

/**
 * The moment at which somebody did something. Whoever pays by a link in a mail is on the site for the first time right after
 * that, and Sources gives that visit the credit (payments/owner.ts). So here too they paid in it, and not before it.
 */
export const doneAt = (e: string) => `coalesce(case when ${fromProvider(e)} then (select (select min(x.ts) from frondsight.events x where x.site_id = ${e}.site_id and x.session_id = v.id)
  from (select s.id, s.started_at as at from frondsight.sessions s where s.site_id = ${e}.site_id and s.account_id = ${e}.account_id order by s.started_at limit 1) v
  join frondsight.accounts a on a.site_id = ${e}.site_id and a.id = ${e}.account_id and a.attributed_by = 'visit' where v.at > ${e}.ts and v.at < ${e}.ts + interval '1 day') end, ${e}.ts)`;

export interface FunnelStepResult {
  label: string; count: number; fromPrevious: number; fromStart: number;
  /** Stopped here with the window closed, and stopped here with time left. */
  dropped: number; waiting: number; medianSeconds: number | null;
  /** Who sends the event of this step, where a funnel counts visitors and no browser ever sends it: the 0 there says nothing about anybody. */
  sentBy?: string;
}
export interface FunnelResult { steps: FunnelStepResult[]; entered: number; completed: number; /** From the first step to the last, for those who finished. */ medianSeconds: number | null; small: boolean; truncated: boolean; segments: { value: string; counts: number[] }[]; progress: FunnelProgress[]; /** Of how many who started nobody knows what the filters ask. They are left out. */ silent: Silent | null }

/** What a funnel can be split by: where somebody came from, the device, or a property of the account. */
export type Split = Dimension | `prop:${string}`;
export const SPLITS = (Object.keys(DIMENSIONS) as Dimension[]).filter(key => key !== "exit");
export const isSplit = (value: unknown): value is Split => typeof value === "string" && ((SPLITS as string[]).includes(value) || /^prop:.{1,64}$/.test(value));

/** Which of these events no browser sends, with who sends them. Their latest 300 decide, so that a name with millions of them is no work. */
export async function sentElsewhere(siteId: string, names: string[]): Promise<Map<string, string>> {
  const rows = names.length ? await ask<{ name: string; source: string }>(siteId, `select n.name, (array_agg(e.source order by e.ts desc))[1] as source from unnest($2::text[]) n(name)
    cross join lateral (select source, visitor_id, ts from frondsight.events where site_id = $1 and name = n.name order by ts desc limit 300) e group by n.name having bool_and(e.visitor_id is null)`, [siteId, names]) : [];
  return new Map(rows.map(row => [row.name, row.source]));
}

/**
 * Reads what counts as a step in time order, and follows everybody through it. Nothing after `now` is looked at. The filters ask
 * for the visit of the first step, the one that counts for somebody, so everybody stands in one part of a funnel and in no other.
 */
export const runFunnel = (site: Site, funnel: FunnelShape, range: Pick<Range, "from" | "to">, by?: Split, now = new Date(), filters: Filters = {}): Promise<FunnelResult> => workOut(site.id, () => follow(site, funnel, range, by, now, filters));

async function follow(site: Site, funnel: FunnelShape, range: Pick<Range, "from" | "to">, by: Split | undefined, now: Date, filters: Filters): Promise<FunnelResult> {
  const windowMs = funnel.window_hours * 3_600_000, params = new Params(), siteParam = params.add(site.id);
  const tests = funnel.steps.map(step => conditionSql(step, params)), mask = tests.map((test, i) => `(case when ${test} then ${1 << i} else 0 end)`).join(" + ");
  const from = params.add(range.from), to = params.add(range.to), early = funnel.ordering === "any" ? params.add(new Date(range.from.getTime() - windowMs)) : from;
  const late = params.add(new Date(Math.min(range.to.getTime() + windowMs, now.getTime() + 60_000)));
  // When somebody does the same step many times in a row, only the first and the last time can change the outcome, so the
  // rest is not read. An event that fits several steps is always read, and so is everything when the order is free.
  // Of two first steps in the same moment, the later id is the later one, whatever is asked about them. Which of them pass is
  // worked out behind `where`: in the list of columns, Postgres would look for everybody who ever paid once for each of them.
  const passes = eventSql(params, { site: siteParam, from, to }, filters, "m"), narrow = passes.tests.length > 0, who = narrow ? ", id, site_id, name, source, session_id, account_id, user_id, visitor_id" : "", order = narrow ? ", id" : "", lacks = silentEvent(filters, "m"), first = "inside and mask & 1 = 1";
  const rows = await ask<FunnelRow & { passes?: boolean; lacks?: boolean[] | null }>(site.id, `
    with found as (
      select ${ENTITY_SQL[funnel.entity]} as entity, (extract(epoch from ${doneAt("e")}) * 1000)::float8 as at, (${mask})::int as mask, (e.ts >= ${from} and e.ts < ${to}) as inside${who.replaceAll(", ", ", e.")}
      from frondsight.events e where e.site_id = ${siteParam} and e.ts >= ${early} and e.ts < ${late} and (${tests.join(" or ")}) and ${notExcluded("e")}
    ), marked as (
      select entity, at, mask, inside${who}, lag((mask, inside)) over w as before, lead((mask, inside)) over w as after, (mask, inside) as this from found where entity is not null
      window w as (partition by entity collate "C" order by at, (mask & -mask)${order})
    )${narrow ? `, passed as (select m.id as fits from marked m${passes.beside} where ${[first, ...passes.tests].join(" and ")})` : ""}
    select entity, at, mask${narrow ? ", fits is not null as passes" : ""}${lacks.length ? `, case when ${first} then array[${lacks.map(([, test]) => test).join(", ")}] end as lacks` : ""} from marked m${narrow ? " left join passed on fits = m.id" : ""}${lacks.length ? besideAccount("m") : ""}
    where ${funnel.ordering === "any" ? "true" : "(mask & (mask - 1)) <> 0 or before is distinct from this or after is distinct from this"}
    order by entity collate "C", at, (mask & -mask)${narrow ? ", m.id" : ""} limit ${MAX_ROWS + 1}`, params.values);

  const truncated = rows.length > MAX_ROWS, total = funnel.steps.length;
  const silent = lacks.map(() => 0); let started = 0, unknown = 0;
  const progress = walk(rows, total, windowMs, { from: range.from.getTime(), to: range.to.getTime() }, funnel.ordering, narrow ? row => {
    const { passes: fits, lacks: missing } = rows[row]; started++;
    if (missing?.includes(true)) { unknown++; missing.forEach((yes, i) => { if (yes) silent[i]++; }); }
    return !!fits;
  } : undefined);
  const count = funnel.steps.map((_, i) => progress.filter(entry => entry.reached > i).length), seconds = (entry: FunnelProgress, a: number, b: number) => Math.abs(entry.times[b] - entry.times[a]) / 1000;
  // Only of a step that nobody reached, so that it never stands beside a number that says the opposite.
  const elsewhere = funnel.entity === "visitor" ? await sentElsewhere(site.id, [...new Set(funnel.steps.flatMap((step, i) => (step.event && !step.page && !count[i] ? [step.event] : [])))]) : null;
  const steps = funnel.steps.map((step, i): FunnelStepResult => {
    const stopped = i === total - 1 ? [] : progress.filter(entry => entry.reached === i + 1), waiting = stopped.filter(entry => isWaiting(entry, windowMs, now)).length;
    return {
      label: stepLabel(step), count: count[i], fromPrevious: i ? (count[i - 1] ? count[i] / count[i - 1] : 0) : 1, fromStart: count[0] ? count[i] / count[0] : 0,
      waiting, dropped: stopped.length - waiting, medianSeconds: i ? median(progress.filter(entry => entry.reached > i).map(entry => seconds(entry, i - 1, i))) : null,
      ...(!step.page && !count[i] && elsewhere?.has(step.event ?? "") ? { sentBy: elsewhere.get(step.event!) } : {}),
    };
  });
  return {
    steps, entered: count[0], completed: count[total - 1], medianSeconds: total > 1 ? median(progress.filter(entry => entry.reached === total).map(entry => seconds(entry, 0, total - 1))) : null,
    small: count[0] < SMALL_BASE, truncated, segments: by && progress.length ? split(progress, total, await splitValues(site, funnel.entity, by, range)) : [], progress,
    silent: unknown ? { keys: lacks.flatMap(([key], i) => (silent[i] ? [key] : [])), many: unknown, of: started } : null,
  };
}

export const isWaiting = (entry: FunnelProgress, windowMs: number, now: Date) => entry.entered + windowMs > now.getTime();

/** The same number of days before, seen as it stood this long into it. A recent start has had less time to finish, and so had these. */
export const runBefore = (site: Site, funnel: FunnelShape, range: Range, now = new Date(), filters: Filters = {}) =>
  runFunnel(site, funnel, { from: range.previousFrom, to: range.previousTo }, undefined, new Date(now.getTime() - (range.from.getTime() - range.previousFrom.getTime())), filters);

function split(progress: FunnelProgress[], steps: number, values: Map<string, string>): FunnelResult["segments"] {
  const groups = new Map<string, number[]>();
  for (const entry of progress) {
    const key = values.get(entry.entity) ?? "(none)", counts = groups.get(key) ?? new Array<number>(steps).fill(0);
    for (let i = 0; i < entry.reached; i++) counts[i]++;
    groups.set(key, counts);
  }
  return [...groups].map(([value, counts]) => ({ value, counts })).sort((a, b) => b.counts[0] - a.counts[0]).slice(0, 25);
}

/** An account keeps the source of its first visit. Nothing else about a visit is kept on the account, so that is read from its first one. */
const ACCOUNT_COLUMN: Partial<Record<Dimension, string>> = { channel: "channel", referrer: "referrer_host", utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_content: "utm_content", utm_term: "utm_term", entry: "landing_path" };

async function splitValues(site: Site, entity: Entity, by: Split, range: Pick<Range, "from" | "to">): Promise<Map<string, string>> {
  const found = new Map<string, string>(), prop = by.startsWith("prop:") ? by.slice(5) : null, kept = prop ? null : ACCOUNT_COLUMN[by as Dimension];
  const read = async (prefix: string, write: (params: Params) => string) => { const params = new Params(); for (const row of await ask<{ id: string; value: string | null }>(site.id, write(params), params.values)) if (row.value !== null) found.set(prefix + row.id, row.value); };
  const visits = (column: string) => (params: Params) => { const said = columnOf(params, by as Dimension, "s"); return `select s.${column} as id, (array_agg(${said} order by s.started_at) filter (where ${said} is not null))[1] as value
    from frondsight.sessions s where s.site_id = ${params.add(site.id)} and s.${column} is not null ${column === "visitor_id" ? `and s.started_at >= ${params.add(range.from)}::timestamptz - interval '1 day' and s.started_at < ${params.add(range.to)}` : ""} group by 1`; };
  const prefix = entity === "mixed" ? "a:" : "";
  if (entity !== "visitor") {
    if (prop || kept) await read(prefix, params => {
      // Whoever has no channel has none of the rest either, and that is not the same as a visit without a campaign.
      const field = prop ? `a.props ->> ${params.add(prop)}` : `case when a.channel is null then '${UNKNOWN}' else a.${kept} end`;
      return entity === "user" ? `select u.id, ${field} as value from frondsight.users u join frondsight.accounts a on a.site_id = u.site_id and a.id = u.account_id where u.site_id = ${params.add(site.id)}` : `select a.id, ${field} as value from frondsight.accounts a where a.site_id = ${params.add(site.id)}`;
    });
    else await read(prefix, visits(entity === "user" ? "user_id" : "account_id"));
  }
  if (!prop && (entity === "visitor" || entity === "mixed")) await read(entity === "mixed" ? "v:" : "", visits("visitor_id"));
  return found;
}

export interface StuckRow { entity: string; accountId: string | null; since: string; deadline: string; waiting: boolean; lastSeen: string | null; props: Record<string, unknown>; channel: string | null; /** Whether any visit of theirs is known. */ visited: boolean; /** Without an account: the visit in which they got so far, or the last before. */ visit: string | null }

/** Who stopped after a step, the latest first, with what we know about each account. Of anybody else it is only where they came from. */
export async function stoppedAt(site: Site, funnel: FunnelShape, progress: FunnelProgress[], step: number, now = new Date(), limit = 200): Promise<StuckRow[]> {
  const stopped = progress.filter(entry => entry.reached === step + 1).sort((a, b) => b.times[step] - a.times[step]).slice(0, limit), all = stopped.map(({ entity }) => entity);
  const idOf = (entity: string) => (funnel.entity === "mixed" ? entity.slice(2) : entity);
  const users = funnel.entity === "user" ? new Map((await ask(site.id, "select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, all])).map(row => [row.id, row.account_id])) : undefined;
  const accountOf = (entity: string): string | null => users?.get(entity) ?? (funnel.entity === "account" || (funnel.entity === "mixed" && entity.startsWith("a:")) ? idOf(entity) : null);
  const ids = all.map(accountOf).filter(Boolean), others = all.filter(entity => !accountOf(entity)).map(idOf), who = funnel.entity === "user" ? "user_id" : "visitor_id";
  const anonymous = stopped.filter(({ entity }) => !accountOf(entity));
  const [accounts, came, during] = await Promise.all([
    ids.length ? ask(site.id, "select id, props, channel, last_seen_at, exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id) as visited from frondsight.accounts a where site_id = $1 and id = any($2)", [site.id, ids]).then(rows => new Map(rows.map(row => [row.id, row]))) : new Map(),
    others.length ? ask<{ id: string; channel: string }>(site.id, `select distinct on (${who}) ${who} as id, channel from frondsight.sessions where site_id = $1 and ${who} = any($2) order by ${who}, started_at`, [site.id, others]).then(rows => new Map(rows.map(row => [row.id, row.channel]))) : new Map<string, string>(),
    others.length ? ask<{ id: string; visit: string | null }>(site.id, `select q.id, (select s.id from frondsight.sessions s where s.site_id = $1 and s.${who} = q.id and s.started_at <= q.at order by s.started_at desc limit 1) as visit from unnest($2::text[], $3::timestamptz[]) as q (id, at)`,
      [site.id, anonymous.map(({ entity }) => idOf(entity)), anonymous.map(({ times }) => new Date(times[step]))]).then(rows => new Map(rows.map(row => [row.id, row.visit]))) : new Map<string, string | null>(),
  ]);
  return stopped.map(entry => {
    const accountId = accountOf(entry.entity), account = accountId ? accounts.get(accountId) : undefined;
    const deadline = entry.entered + funnel.window_hours * 3_600_000;
    return {
      entity: idOf(entry.entity), accountId, since: new Date(entry.times[step]).toISOString(), deadline: new Date(deadline).toISOString(), waiting: deadline > now.getTime(),
      lastSeen: account?.last_seen_at?.toISOString() ?? null, props: account?.props ?? {}, channel: (accountId ? account?.channel : came.get(idOf(entry.entity))) ?? null, visited: accountId ? account?.visited ?? false : came.has(idOf(entry.entity)), visit: accountId ? null : during.get(idOf(entry.entity)) ?? null,
    };
  });
}
