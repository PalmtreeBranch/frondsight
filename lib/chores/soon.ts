import { one, sql } from "../core/db.ts";

/** Which row it is: one for each site, and one without a site for the whole install. */
const ROW = "id = $1 and site_id is not distinct from $2";

/** Has it done as soon as somebody is free, for whoever has just connected something or presses "Try again". When it is being done at this moment, it is done once more. */
export const runSoon = (id: string, siteId: string | null) => sql(`insert into frondsight.chores as c (id, site_id, next_at) values ($1, $2, now())
  on conflict (id, coalesce(site_id, '')) do update set next_at = least(c.next_at, now()), failed = 0`, [id, siteId]);

export interface ChoreRow { lastAt: Date | null; okAt: Date | null; nextAt: Date; /** How many times in a row it went wrong. */ failed: number; error: string | null; state: Record<string, unknown> }
/** How it stands with it, for the page that shows it. */
export const choreRow = async (id: string, siteId: string | null): Promise<ChoreRow | undefined> => one<ChoreRow>(`select last_at as "lastAt", ok_at as "okAt", next_at as "nextAt", failed, error, state from frondsight.chores where ${ROW}`, [id, siteId]);

/** What goes wrong again and again for the whole install. Nobody but whoever runs it would notice. */
export const failingChores = () => sql<{ id: string; error: string; failed: number; okAt: Date | null }>(`select id, error, failed, ok_at as "okAt" from frondsight.chores where site_id is null and failed >= 3 order by id`);
