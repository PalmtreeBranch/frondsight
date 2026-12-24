import type { Site } from "../core/sites.ts";
import { listAccounts, type AccountRow } from "./accounts.ts";
import { ask } from "./ask.ts";
import { credit, isModel, type Model } from "./attribution-math.ts";
import { isSourceBy, load, partOf, pathOf, said, SEEN, seenOf, share, type Seen, type SourceBy } from "./attribution.ts";
import { wantsVisit, type Filters } from "./filters.ts";
import type { Range } from "./range.ts";

/** The two numbers of the reports about sources that can be listed, by the names that stand in an address: `/<site>/accounts?new=paid`. */
export const NEW = ["signed_up", "paid"] as const;
export type New = (typeof NEW)[number];

export interface NewQuestion {
  what: New; model: Model;
  /** Only those of whom that much is known. */ seen: Seen[] | null;
  /** Only what one row of a report counts that no filter can say, such as "No known visit". */ row: { by: SourceBy; value: string } | null;
}
/** What an address asks for. Null when it is about all accounts. */
export function newIn(query: Record<string, string | string[] | undefined>): NewQuestion | null {
  const read = (name: string) => { const value = query[name]; return typeof value === "string" ? value : ""; }, what = NEW.find(one => one === read("new")), by = read("by"), model = read("credit"), seen = SEEN.filter(one => read("seen").split(",").includes(one));
  return what ? { what, model: isModel(model) ? model : "first", seen: seen.length && seen.length < SEEN.length ? seen : null, row: isSourceBy(by) && read("row") ? { by, value: read("row") } : null } : null;
}

export interface Newcomer {
  /** Null for somebody who paid without an account. Then `user` is who it was. */ account: string | null; user: string | null;
  /** When they signed up or became a customer. */ at: number;
  /** How much of them counts: less than one when visits that are left out have a share in them. */ part: number;
  /** Where the visit came from that got the most of what counts here. Null when none is known. */ channel: string | null;
}
/** Who stands behind a number of new accounts or new customers, the latest first. The parts add up to that number, because the same visits get the same credit. */
export async function newcomers(site: Site, range: Range, { what, model, seen, row }: NewQuestion, filters: Filters = {}): Promise<{ people: Newcomer[]; sum: number; truncated: boolean }> {
  const { people, signups, customers, truncated } = await load(site, range, { by: row ? row.by : [], filters, signups: what === "signed_up", visits: true }), narrowed = wantsVisit(filters);
  const all = what === "paid" ? customers.map(({ who, at }) => ({ who, at })) : [...signups].map(([who, at]) => ({ who, at }));
  const listed = all.flatMap(({ who, at }) => {
    const person = people.get(who), path = person ? pathOf(person, at) : [];
    let part = 0;
    if (!seen || seen.includes(seenOf(person, path))) { if (row) share(person, path, model, narrowed, (value, weight) => { if (value === row.value) part += weight; }); else part = partOf(path, model, narrowed); }
    if (part < 1e-9) return [];
    const weights = credit(path, model), most = path.reduce((best, step, i) => (step.inside && (!row || said(step) === row.value) && (best < 0 || weights[i] > weights[best]) ? i : best), -1);
    return [{ account: who.startsWith("a:") ? who.slice(2) : null, user: who.startsWith("a:") ? null : who.slice(2), at, part, channel: most < 0 ? null : path[most].channel }];
  }).sort((a, b) => b.at - a.at);
  return { people: listed, sum: listed.reduce((sum, { part }) => sum + part, 0), truncated };
}

export interface NewRow extends Newcomer { /** Null without an account. */ known: AccountRow | null; revenue: number }
/** The same with what is known of them today. */
export async function newRows(site: Site, people: Newcomer[]): Promise<NewRow[]> {
  const ids = people.flatMap(({ account }) => (account === null ? [] : [account])), users = people.flatMap(({ user }) => (user === null ? [] : [user]));
  const [{ rows }, paid] = await Promise.all([
    ids.length ? listAccounts(site, { ids, perPage: ids.length }) : { rows: [] },
    users.length ? ask<{ id: string; revenue: number }>(site.id, "select user_id as id, sum(revenue)::float8 as revenue from frondsight.events where site_id = $1 and user_id = any($2::text[]) and account_id is null and revenue is not null and currency = $3 group by 1", [site.id, users, site.currency]) : [],
  ]);
  const known = new Map(rows.map(row => [row.id, row])), spent = new Map(paid.map(({ id, revenue }) => [id, revenue]));
  return people.map(one => { const found = one.account === null ? null : known.get(one.account) ?? null; return { ...one, known: found, revenue: found ? found.revenue : spent.get(one.user ?? "") ?? 0 }; });
}
