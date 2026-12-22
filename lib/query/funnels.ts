import { one, Params, sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { conditionLabel, conditionSql, parseCondition, type Step } from "./conditions.ts";
import { median, walk, type FunnelProgress, type FunnelRow } from "./funnel-math.ts";
import { notExcluded } from "./filters.ts";
import type { Range } from "./range.ts";

export type Entity = "account" | "user" | "visitor" | "mixed";
export interface Funnel { id: string; site_id: string; name: string; entity: Entity; ordering: "sequential" | "any"; window_hours: number; steps: Step[]; position: number; created_at: Date }

/** Below this many, one account more or less moves the rate by several points, so the interface says so. */
export const SMALL_BASE = 30;
const MAX_ROWS = 1_000_000;

export const listFunnels = (siteId: string) => sql<Funnel>("select * from frondsight.funnels where site_id = $1 order by position, created_at", [siteId]);
export const getFunnel = (siteId: string, id: string) => /^[0-9a-f-]{36}$/i.test(id) ? one<Funnel>("select * from frondsight.funnels where site_id = $1 and id = $2", [siteId, id]) : Promise.resolve(undefined);

export function parseFunnel(input: any): Pick<Funnel, "name" | "entity" | "ordering" | "window_hours" | "steps"> {
  const name = String(input?.name ?? "").trim().slice(0, 80);
  if (!name) throw new Error("Give the funnel a name.");
  if (!["account", "user", "visitor", "mixed"].includes(input.entity)) throw new Error("Choose what the funnel counts.");
  const window_hours = Math.round(Number(input.window_hours));
  if (!(window_hours >= 1 && window_hours <= 8760)) throw new Error("The window must be between one hour and one year.");
  if (!Array.isArray(input.steps) || input.steps.length < 2) throw new Error("A funnel needs at least two steps.");
  if (input.steps.length > 12) throw new Error("A funnel can have up to 12 steps.");
  return {
    name, entity: input.entity, ordering: input.ordering === "any" ? "any" : "sequential", window_hours,
    steps: input.steps.map((step: Step) => ({ ...parseCondition(step), ...(step.label?.trim() ? { label: step.label.trim().slice(0, 60) } : {}) })),
  };
}

const ENTITY_SQL: Record<Entity, string> = {
  account: "e.account_id", user: "e.user_id", visitor: "e.visitor_id",
  mixed: "coalesce('a:' || e.account_id, 'v:' || e.visitor_id)",
};

export interface FunnelStepResult {
  label: string; count: number; fromPrevious: number; fromStart: number;
  /** Stopped here with the window closed, and stopped here with time left. */
  dropped: number; waiting: number; medianSeconds: number | null;
}
export interface FunnelResult { steps: FunnelStepResult[]; entered: number; completed: number; small: boolean; truncated: boolean; segments: { value: string; counts: number[] }[]; progress: FunnelProgress[] }

export async function runFunnel(site: Site, funnel: Pick<Funnel, "entity" | "ordering" | "window_hours" | "steps">, range: Range, by?: string, now = new Date()): Promise<FunnelResult> {
  const windowMs = funnel.window_hours * 3_600_000;
  const params = new Params();
  const siteParam = params.add(site.id);
  const tests = funnel.steps.map(step => conditionSql(step, params));
  const early = funnel.ordering === "any" ? new Date(range.from.getTime() - windowMs) : range.from;
  const byProp = by?.startsWith("prop:") ? by.slice(5) : undefined;
  const mask = tests.map((test, i) => `(case when ${test} then ${1 << i} else 0 end)`).join(" + ");
  const rows = await sql<{ entity: string; at: number; mask: number; channel: string | null; country: string | null; device: string | null }>(`
    select * from (
      select ${ENTITY_SQL[funnel.entity]} as entity, (extract(epoch from e.ts) * 1000)::float8 as at, (${mask})::int as mask, e.channel, e.country, e.device
      from frondsight.events e
      where e.site_id = ${siteParam} and e.ts >= ${params.add(early)} and e.ts < ${params.add(new Date(range.to.getTime() + windowMs))}
        and (${tests.join(" or ")}) and ${notExcluded("e")}
    ) m where entity is not null order by entity collate "C", at, (mask & -mask) limit ${MAX_ROWS + 1}`, params.values);

  const truncated = rows.length > MAX_ROWS;
  const progress = walk(rows as FunnelRow[], funnel.steps.length, windowMs, { from: range.from.getTime(), to: range.to.getTime() }, funnel.ordering);
  const count = funnel.steps.map((_, i) => progress.filter(entry => entry.reached > i).length);
  const steps = funnel.steps.map((step, i): FunnelStepResult => {
    const last = i === funnel.steps.length - 1;
    const stopped = last ? [] : progress.filter(entry => entry.reached === i + 1);
    const waiting = stopped.filter(entry => entry.entered + windowMs > now.getTime()).length;
    return {
      label: step.label || conditionLabel(step), count: count[i], fromPrevious: i ? (count[i - 1] ? count[i] / count[i - 1] : 0) : 1, fromStart: count[0] ? count[i] / count[0] : 0,
      waiting, dropped: stopped.length - waiting, medianSeconds: i ? median(progress.filter(entry => entry.reached > i).map(entry => Math.abs(entry.times[i] - entry.times[i - 1]) / 1000)) : null,
    };
  });

  const segments: FunnelResult["segments"] = [];
  if (by && progress.length) {
    const value = new Map<string, string>();
    if (["country", "device"].includes(by) || (by === "channel" && funnel.entity !== "account")) {
      for (const row of rows) if (!value.has(row.entity) && row[by as "channel"]) value.set(row.entity, row[by as "channel"]!);
    } else if (funnel.entity === "account" || funnel.entity === "mixed" || funnel.entity === "user") {
      const field = byProp ? "a.props ->> $2" : "a.channel";
      const accounts = funnel.entity === "user"
        ? await sql(`select u.id, ${field} as value from frondsight.users u join frondsight.accounts a on a.site_id = u.site_id and a.id = u.account_id where u.site_id = $1 ${byProp ? "" : "and $2::text is null"}`, [site.id, byProp ?? null])
        : await sql(`select a.id, ${field} as value from frondsight.accounts a where a.site_id = $1 ${byProp ? "" : "and $2::text is null"}`, [site.id, byProp ?? null]);
      for (const row of accounts) if (row.value) value.set(funnel.entity === "mixed" ? `a:${row.id}` : row.id, row.value);
    }
    const groups = new Map<string, number[]>();
    for (const entry of progress) {
      const key = value.get(entry.entity) ?? "Unknown";
      const counts = groups.get(key) ?? funnel.steps.map(() => 0);
      for (let i = 0; i < entry.reached; i++) counts[i]++;
      groups.set(key, counts);
    }
    segments.push(...[...groups].map(([key, counts]) => ({ value: key, counts })).sort((a, b) => b.counts[0] - a.counts[0]).slice(0, 20));
  }
  return { steps, entered: count[0], completed: count[count.length - 1], small: count[0] < SMALL_BASE, truncated, segments, progress };
}

export interface StuckRow { entity: string; accountId: string | null; since: string; deadline: string; waiting: boolean; lastSeen: string | null; props: Record<string, unknown>; channel: string | null }

/** Who stopped after a step, longest-waiting last, with what we know about each account. */
export async function stoppedAt(site: Site, funnel: Funnel, range: Range, step: number, now = new Date(), limit = 200): Promise<StuckRow[]> {
  const { progress } = await runFunnel(site, funnel, range, undefined, now);
  const stopped = progress.filter(entry => entry.reached === step + 1).sort((a, b) => b.times[step] - a.times[step]).slice(0, limit);
  const accountOf = (entity: string) => funnel.entity === "account" ? entity : funnel.entity === "mixed" && entity.startsWith("a:") ? entity.slice(2) : null;
  const users = funnel.entity === "user" ? new Map((await sql("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, stopped.map(entry => entry.entity)])).map(row => [row.id, row.account_id])) : undefined;
  const ids = stopped.map(entry => users?.get(entry.entity) ?? accountOf(entry.entity)).filter(Boolean);
  const accounts = new Map((await sql("select id, props, channel, last_seen_at from frondsight.accounts where site_id = $1 and id = any($2)", [site.id, ids])).map(row => [row.id, row]));
  return stopped.map(entry => {
    const accountId = users?.get(entry.entity) ?? accountOf(entry.entity), account = accountId ? accounts.get(accountId) : undefined;
    const deadline = entry.entered + funnel.window_hours * 3_600_000;
    return {
      entity: entry.entity.replace(/^[av]:/, ""), accountId: accountId ?? null, since: new Date(entry.times[step]).toISOString(), deadline: new Date(deadline).toISOString(), waiting: deadline > now.getTime(),
      lastSeen: account?.last_seen_at?.toISOString() ?? null, props: account?.props ?? {}, channel: account?.channel ?? null,
    };
  });
}
