import type { Chore } from "../chores/types.ts";
import { sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import { goOn } from "./keys.ts";
import { daysText } from "./plan.ts";
import { listImports, takeBack, type Import } from "./store.ts";

/** Nobody went on with an upload for so long, so what arrived of it goes. */
const LEFT_ALONE = "7 days";
/** What there is to do for an import, or nothing: to take it back, to make its last sums, to read on with its key. */
const TODO = `case when i.source = 'own' then null when i.state ? 'leaving' then 'go on' when i.ready then null when i.state ? 'all' then 'go on'
  when i.secret_enc is null then case when i.created_at < now() - interval '${LEFT_ALONE}' then 'take back' end
  when i.state ? 'wait' then case when (i.state->>'wait')::timestamptz <= now() then 'go on' end when i.error is null then 'go on' end`;

/** For so long it begins something new. A question can take fifteen seconds more, and after twenty in all the time is up. */
const TIME = 8_000;
export interface News { subject: string; lines: string[]; go: string }
/** What a mail says once an import is ready, or cannot go on without somebody. */
export function newsOf(site: Pick<Site, "name">, { name, about, days, error, enough, notes }: Import, ready: boolean): News {
  const from = `${name}${about ? ` (${about})` : ""}`;
  return ready ? { subject: `${site.name}: your history from ${name} is in`, lines: [`The numbers from ${from} are complete: ${daysText(days)}. They stand in the reports before the first day that FrondSight counted itself.`, ...notes], go: "settings" }
    : { subject: `${site.name}: the import from ${name} has stopped`, lines: [error ?? "It cannot go on by itself.", `What came from ${from} so far is kept. Open the settings and go on, ${enough ? "let what is there count, " : ""}or take it back.`], go: "settings" };
}

/**
 * Reads on with keys, makes the last sums of what has arrived, and deletes what was taken back. A page only shows how far an
 * import is, so it can be closed. `tell` is for the mail when an import is ready or has stopped, and hears of each of them once.
 */
export const importChore = (tell?: (site: Site, key: string, news: News) => Promise<unknown>): Chore => ({
  id: "imports", everyMinutes: 1, outside: true,
  sites: `select distinct i.site_id from frondsight.imports i join frondsight.sites s on s.id = i.site_id where s.closed_at is null and ${TODO} is not null`,
  async run(site, { now, signal }) {
    if (!site || !(await standing(site.workspace_id)).reports) return;
    const until = performance.now() + TIME;
    let more = false;
    for (const { id, todo } of await sql<{ id: number; todo: "go on" | "take back" }>(`select * from (select i.id, ${TODO} as todo from frondsight.imports i where i.site_id = $1) x where todo is not null order by id`, [site.id])) {
      const forMs = until - performance.now();
      if (signal.aborted || forMs <= 0) { more = true; break; }
      const byKey = (await listImports(site)).some(one => one.id === id && one.byKey), end = todo === "take back" ? ((await takeBack(site, id, { forMs })) ? "gone" : "more") : await goOn(site, id, { forMs, signal });
      if (end === "more") more = true;
      const ended = tell && byKey && (end === "ready" || end === "stopped") ? (await listImports(site)).find(one => one.id === id) : undefined;
      // Once a day at most, also when somebody tries again and again.
      if (ended) await tell!(site, `import:${id}:${end}:${now.toISOString().slice(0, 10)}`, newsOf(site, ended, end === "ready"));
    }
    return more ? { again: 0 } : undefined;
  },
});
