import { isUuid, one, sql, tx } from "./core/db.ts";
import type { Site } from "./core/sites.ts";
import { parseFunnel, type Funnel, type FunnelDraft } from "./query/funnels.ts";
import { roomFor } from "./workspace/caps.ts";

/** What can be done with the saved funnels of a site, for the pages and for a program alike. With `dry` it only checks, and says what would be there. */
type Of = Pick<Site, "id">;
export const FUNNEL_GONE = "This funnel no longer exists.";
const COLUMNS = "id, name, entity, ordering, window_hours, steps, off_at";
export type SavedFunnel = Pick<Funnel, "id" | "name" | "entity" | "ordering" | "window_hours" | "steps" | "off_at">;
const idOf = (id: unknown): string => { if (!isUuid(id)) throw new Error(FUNNEL_GONE); return id; };
const there = async (site: Of, id: unknown): Promise<SavedFunnel> => { const found = await one<SavedFunnel>(`select ${COLUMNS} from frondsight.funnels where site_id = $1 and id = $2`, [site.id, idOf(id)]); if (!found) throw new Error(FUNNEL_GONE); return found; };

/** A new one goes to the end of the list. `once` refuses a name that is taken, so that a script which runs twice makes one funnel. */
export async function addFunnel(site: Of, input: unknown, { dry = false, once = false } = {}): Promise<SavedFunnel | FunnelDraft> {
  const draft = parseFunnel(input);
  return tx(async db => {
    await roomFor("funnels", site.id, db);
    // Two that come at the same moment do it one after the other, or both would find their name free.
    await db.query("select 1 from frondsight.sites where id = $1 for no key update", [site.id]);
    const taken = once && (await db.query("select id from frondsight.funnels where site_id = $1 and lower(name) = lower($2) order by position, created_at limit 1", [site.id, draft.name])).rows[0];
    if (taken) throw new Error(`There is a funnel called ${JSON.stringify(draft.name)} already. To change it, give its id: ${taken.id}.`);
    if (dry) return draft;
    return (await db.query(`insert into frondsight.funnels (site_id, name, entity, ordering, window_hours, steps, position) values ($1, $2, $3, $4, $5, $6, (select coalesce(max(position), 0) + 1 from frondsight.funnels where site_id = $1)) returning ${COLUMNS}`,
      [site.id, draft.name, draft.entity, draft.ordering, draft.window_hours, JSON.stringify(draft.steps)])).rows[0] as SavedFunnel;
  });
}
/** Puts what is given in the place of all that the funnel says. */
export async function changeFunnel(site: Of, id: unknown, input: unknown, dry = false): Promise<SavedFunnel> {
  const draft = parseFunnel(input), was = await there(site, id);
  if (dry) return { ...was, ...draft };
  const [row] = await sql<SavedFunnel>(`update frondsight.funnels set name = $3, entity = $4, ordering = $5, window_hours = $6, steps = $7 where site_id = $1 and id = $2 returning ${COLUMNS}`, [site.id, was.id, draft.name, draft.entity, draft.ordering, draft.window_hours, JSON.stringify(draft.steps)]);
  if (!row) throw new Error(FUNNEL_GONE);
  return row;
}
/** One that is off keeps its place, its steps and everything that has happened. Only its numbers are no longer worked out where nobody asks for them. */
export async function switchFunnel(site: Of, id: unknown, on: unknown, dry = false): Promise<SavedFunnel> {
  if (typeof on !== "boolean") throw new Error("on must be true or false.");
  const was = await there(site, id), off_at = on ? null : was.off_at ?? new Date();
  if (!dry) await sql("update frondsight.funnels set off_at = $3 where site_id = $1 and id = $2", [site.id, was.id, off_at]);
  return { ...was, off_at };
}
/** The order that somebody wants. Those that are not named, such as one that was made a moment ago, stay behind them as they were. */
export async function orderFunnels(site: Of, ids: unknown, dry = false): Promise<string[]> {
  if (!Array.isArray(ids) || !ids.length || ids.length > 1_000) throw new Error("Give a list with the ids of the funnels, the first one first.");
  const wanted = [...new Set(ids.map(idOf))];
  return tx(async db => {
    const all: string[] = (await db.query("select id from frondsight.funnels where site_id = $1 order by position, created_at for update", [site.id])).rows.map(row => row.id);
    if (wanted.some(id => !all.includes(id))) throw new Error("One of these funnels no longer exists. Load the list again.");
    const next = [...wanted, ...all.filter(id => !wanted.includes(id))];
    if (!dry) await db.query("update frondsight.funnels f set position = x.n from unnest($2::uuid[]) with ordinality as x(id, n) where f.site_id = $1 and f.id = x.id", [site.id, next]);
    return next;
  });
}
export async function deleteFunnel(site: Of, id: unknown, dry = false): Promise<{ id: string; name: string }> {
  const { id: found, name } = await there(site, id);
  if (!dry) await sql("delete from frondsight.funnels where site_id = $1 and id = $2", [site.id, found]);
  return { id: found, name };
}
