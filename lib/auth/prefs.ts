import { one, type Queryable } from "../core/db.ts";

/**
 * What somebody chose for themselves: the order of their sites, how they left a page. One name for each thing and each written
 * by itself, so that two tabs do not undo each other. Nothing in here says what somebody may see: who asks for a site is
 * checked as always, and a name of a site that is gone does no harm.
 */
export type Prefs = Record<string, unknown>;

/** In bytes, for everything that one person chose. */
const MOST = 20_000;

export const prefsOf = async (memberId: string): Promise<Prefs> => (await one<{ prefs: Prefs }>("select prefs from frondsight.members where id = $1", [memberId]))?.prefs ?? {};

/** Null takes the name away. What would need too much room is not kept, and the answer is false. */
export async function keepPref(memberId: string, name: string, value: unknown): Promise<boolean> {
  const change = value === null || value === undefined ? "prefs - $2::text" : "prefs || jsonb_build_object($2::text, $3::jsonb)";
  return Boolean(await one(`update frondsight.members set prefs = ${change} where id = $1 and octet_length((${change})::text) <= ${MOST} returning 1`, [memberId, name, ...(change.includes("$3") ? [JSON.stringify(value)] : [])]));
}

/** Takes several names away and puts others in, all at once. False, and nothing changed, when it would need too much room. */
export async function keepWithin(client: Queryable, memberId: string, away: string[], values: Prefs): Promise<boolean> {
  const { rows } = await client.query(`update frondsight.members set prefs = (prefs - $2::text[]) || $3::jsonb where id = $1 and octet_length(((prefs - $2::text[]) || $3::jsonb)::text) <= ${MOST} returning 1`, [memberId, away, JSON.stringify(values)]);
  return rows.length > 0;
}
