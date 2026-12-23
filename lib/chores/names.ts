import { several } from "../format.ts";
import { sql } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { tellOperator } from "../operator-notes.ts";
import { COST, MOST, tend } from "../domain/certificate.ts";
import { leadsNowhere } from "../domain/look.ts";
import { target } from "../domain/name.ts";
import { SOON } from "../domain/say.ts";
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
      where n.gone_at is null and n.try_at <= now() + interval '30 seconds' and s.closed_at is null and w.closed_at is null and w.suspended_at is null order by n.try_at limit ${ROUND}`), left = [...due];
    // One that goes wrong must not hold up the others.
    const work = async () => { for (let next = left.shift(); next && !signal.aborted; next = left.shift()) { const { site_id, name } = next; await tend(site_id, name, EACH).catch(error => console.error(`[frondsight] could not look at ${name}:`, error instanceof Error ? error.message : error)); } };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    await watch();
    return due.length === ROUND || left.length ? { again: 0 } : {};
  },
};

/** On an install of one's own everything goes to the log only, and there once a day is enough. */
const told = new Map<string, string>();
/** What whoever runs this has to hear of, with the names and customers it is about. The same is told once a day. */
async function watch() {
  // Nobody renews the certificates of those who are closed or suspended, and there is nothing to do about that.
  const lately = "n.asked_at > now() - interval '3 hours'", missed = `n.waits = 'rest' and ${lately}`, kept = "n.gone_at is null and s.closed_at is null and w.closed_at is null and w.suspended_at is null", ending = `n.certificate_until between now() and now() + $1 * interval '1 millisecond' and n.state = 'good' and n.error is null and ${kept}`, first = (which: string) => `(array_agg(n.name order by n.name) filter (where ${which}))[1:5]`;
  const [now] = await sql<{ all: number; tries: number; missed: number; missing: string[]; ending: number; soon: string[] }>(`select count(*) filter (where ${kept}) as all, coalesce(sum(${COST}) filter (where ${lately}), 0)::int as tries, count(*) filter (where ${missed}) as missed, ${first(missed)} as missing, count(*) filter (where ${ending}) as ending, ${first(ending)} as soon from frondsight.site_names n join frondsight.sites s on s.id = n.site_id join frondsight.workspaces w on w.id = s.workspace_id`, [SOON]);
  const day = new Date().toISOString().slice(0, 10), some = (names: string[], all: number) => `${names.join(", ")}${all > names.length ? ` and ${all - names.length} more` : ""}`, whose = hosted() ? "names of customers" : "names of your sites", see = hosted() ? '"Names of customers" in docs/service.md' : "docs/own-domain.md";
  const tell = async (about: string, text: string) => { if (!hosted()) { if (told.get(about) === day) return; told.set(about, day); } await tellOperator(`names ${about} ${day}`, text); };
  if (now.all && await leadsNowhere(target())) await tell("target", `The records for ${whose} lead to ${target()}, and that name has no address itself. So none of them works, and none gets a certificate. Give it an A record with the address of this server: see ${see}.`);
  if (now.tries >= MOST / 2) {
    const most = await sql<{ id: string; name: string; tries: number }>(`select w.id, w.name, sum(${COST})::int as tries from frondsight.site_names n join frondsight.sites s on s.id = n.site_id join frondsight.workspaces w on w.id = s.workspace_id where ${lately} group by w.id order by tries desc, w.id limit 3`);
    await tell("many", `Many ${whose} were added at once. Their certificates took ${now.tries} orders within three hours, where one that fails counts for four. The authority takes 300, and here the next one waits after ${MOST}. Most came from ${most.map(one => `${one.name} (${one.id}): ${one.tries}`).join(", ")}.`);
  }
  if (now.missed >= 3) await tell("missed", `${several(now.missed, "certificate")} for ${whose} did not come within three hours: ${some(now.missing, now.missed)}. When it is always the same for all of them, something is wrong on this server: see ${see}.`);
  if (now.ending) await tell("ending", `${several(now.ending, "certificate")} for ${whose} ${now.ending === 1 ? "ends" : "end"} within ten days: ${some(now.soon, now.ending)}. Caddy should have a new one long before: see ${see}.`);
}
