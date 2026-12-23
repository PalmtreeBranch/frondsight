import { several } from "../format.ts";
import { sql } from "../core/db.ts";
import { tellOperator } from "../operator-notes.ts";
import { COST, MOST, tend } from "../domain/certificate.ts";
import { target } from "../domain/name.ts";
import type { Chore } from "./types.ts";

/** How many are looked at in one go, and how many of them at the same time. */
const ROUND = 40, AT_ONCE = 8, EACH = 15_000;

/**
 * Looks where the names of customers lead: often while somebody waits for a new one, and once a day afterwards, which also
 * keeps their certificates new. `web` does the first steps itself while somebody looks at the page.
 */
export const names: Chore = {
  id: "names", sites: null, everyMinutes: 1, outside: true,
  async run(_, { signal }) {
    if (!target()) return {};
    await sql("delete from frondsight.site_names where gone_at < now() - interval '7 days'");
    // What is due half a minute from now is taken along, or a look every minute would come every other time.
    const due = await sql<{ site_id: string; name: string }>(`select n.site_id, n.name from frondsight.site_names n join frondsight.sites s on s.id = n.site_id join frondsight.workspaces w on w.id = s.workspace_id
      where n.gone_at is null and n.try_at <= now() + interval '30 seconds' and s.closed_at is null and w.closed_at is null order by n.try_at limit ${ROUND}`), left = [...due];
    // One that goes wrong must not hold up the others.
    const work = async () => { for (let next = left.shift(); next && !signal.aborted; next = left.shift()) { const { site_id, name } = next; await tend(site_id, name, EACH).catch(error => console.error(`[frondsight] could not look at ${name}:`, error instanceof Error ? error.message : error)); } };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    await watch();
    return due.length === ROUND || left.length ? { again: 0 } : {};
  },
};

/** What whoever runs this has to hear of, with the names and customers it is about. The same is told once a day. */
async function watch() {
  const lately = "n.asked_at > now() - interval '3 hours'", missed = `n.waits = 'rest' and ${lately}`, ending = "n.certificate_until between now() and now() + interval '14 days' and n.state = 'good' and n.gone_at is null and n.error is null", first = (which: string) => `(array_agg(n.name order by n.name) filter (where ${which}))[1:5]`;
  const [now] = await sql<{ tries: number; missed: number; missing: string[]; ending: number; soon: string[] }>(`select coalesce(sum(${COST}) filter (where ${lately}), 0)::int as tries, count(*) filter (where ${missed}) as missed, ${first(missed)} as missing, count(*) filter (where ${ending}) as ending, ${first(ending)} as soon from frondsight.site_names n`);
  const day = new Date().toISOString().slice(0, 10), some = (names: string[], all: number) => `${names.join(", ")}${all > names.length ? ` and ${all - names.length} more` : ""}`;
  if (now.tries >= MOST / 2) {
    const most = await sql<{ id: string; name: string; tries: number }>(`select w.id, w.name, sum(${COST})::int as tries from frondsight.site_names n join frondsight.sites s on s.id = n.site_id join frondsight.workspaces w on w.id = s.workspace_id where ${lately} group by w.id order by tries desc, w.id limit 3`);
    await tellOperator(`names many ${day}`, `Customers added many names of their own at once. Their certificates took ${now.tries} orders within three hours, where one that fails counts for four. The authority takes 300, and here the next one waits after ${MOST}. Most came from ${most.map(one => `${one.name} (${one.id}): ${one.tries}`).join(", ")}.`);
  }
  if (now.missed >= 3) await tellOperator(`names missed ${day}`, `${several(now.missed, "certificate")} for names of customers did not come within three hours: ${some(now.missing, now.missed)}. When it is always the same for all of them, something is wrong on this server: see "Names of customers" in docs/service.md.`);
  if (now.ending) await tellOperator(`names ending ${day}`, `${several(now.ending, "certificate")} for names of customers ${now.ending === 1 ? "ends" : "end"} within 14 days: ${some(now.soon, now.ending)}. Caddy should have a new one long before. See "Names of customers" in docs/service.md.`);
}
