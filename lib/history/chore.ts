import type { Chore } from "../chores/types.ts";
import { sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import { goOn } from "./keys.ts";
import { daysText } from "./plan.ts";
import { countAsIs, listImports, PATIENCE, takeBack, toldOf, type Import, type KeepCustomers } from "./store.ts";

/** Nobody went on with an upload for so long, so what arrived of it goes. */
const LEFT_ALONE = "7 days";
/** What there is to do for an import, or nothing: to take it back, to tell somebody, to make its last sums, to read on with its key, to let it count because nobody has cared for it long enough. */
const TODO = `case when i.source = 'own' then null when i.state ? 'leaving' then 'go on' when i.state ? 'tell' then 'tell' when i.ready then null when i.state ? 'all' then 'go on'
  when i.secret_enc is null then case when i.created_at < now() - interval '${LEFT_ALONE}' then 'take back' end
  when i.state ? 'wait' then case when (i.state->>'wait')::timestamptz <= now() then 'go on' end when i.error is null then 'go on'
  when (i.state->>'stopped')::timestamptz < now() - interval '${PATIENCE} days' then case when i.state ? 'whole' then 'count' else 'take back' end end`;

/** For so long it begins something new. A question can take fifteen seconds more, and after twenty in all the time is up. */
const TIME = 8_000;
export interface News { subject: string; lines: string[]; go: string }
/** What a mail says once an import is ready, or cannot go on without somebody. */
export function newsOf(site: Pick<Site, "name">, { name, about, days, error, enough, notes }: Import, ready: boolean): News {
  const from = `${name}${about ? ` (${about})` : ""}`;
  return ready ? { subject: `${site.name}: your history from ${name} is in`, lines: [days.length ? `The numbers from ${from} are in: ${daysText(days)}. They stand in the reports before the first day that FrondSight counted itself.` : `The numbers from ${from} are in, but another import has all of its days by now. So nothing of them counts.`, ...notes], go: "import" }
    : { subject: `${site.name}: the import from ${name} has stopped`, lines: [error ?? "It cannot go on by itself.", `What came from ${from} so far is kept. Open the page of your imports and go on, ${enough ? "let what is there count, " : ""}or take it back.`,
      `When nobody does anything for ${PATIENCE} days, ${enough ? "what is there counts by itself" : "it is taken back by itself"}.`], go: "import" };
}

/**
 * Reads on with keys, makes the last sums of what has arrived, and deletes what was taken back. A page only shows how far an
 * import is, so it can be closed. `tell` is for the mail when an import with a key is ready or has stopped. When it fails, it is
 * asked again later with the same key. `keep` stores the customers that `startReading` was told to bring along.
 */
export const importChore = (tell?: (site: Site, key: string, news: News) => Promise<unknown>, keep?: KeepCustomers): Chore => ({
  id: "imports", everyMinutes: 1, outside: true,
  sites: `select distinct i.site_id from frondsight.imports i join frondsight.sites s on s.id = i.site_id where s.closed_at is null and ${TODO} is not null`,
  async run(site, { now, signal }) {
    if (!site || !(await standing(site.workspace_id)).reports) return;
    const until = performance.now() + TIME;
    let more = false, failed: unknown;
    for (const { id, todo } of await sql<{ id: number; todo: "go on" | "take back" | "tell" | "count" }>(`select * from (select i.id, ${TODO} as todo from frondsight.imports i where i.site_id = $1) x where todo is not null order by id`, [site.id])) {
      const forMs = until - performance.now();
      if (signal.aborted || forMs <= 0) { more = true; break; }
      if (todo === "tell") continue;
      // One that cannot go on must not hold up the others of the site.
      try {
        if (todo === "count") await countAsIs(site, id, true);
        if ((todo === "take back" ? (await takeBack(site, id, { forMs })) ? "gone" : "more" : await goOn(site, id, { forMs, signal, keep })) === "more") more = true;
      } catch (error) { failed ??= error; }
    }
    for (const one of (await listImports(site)).filter(({ untold }) => untold)) {
      const ready = one.status === "ready";
      // Once a day at most, also when somebody tries again and again.
      await tell?.(site, `import:${one.id}:${ready ? "ready" : "stopped"}:${now.toISOString().slice(0, 10)}`, newsOf(site, one, ready));
      await toldOf(site, one.id);
    }
    if (failed) throw failed;
    return more ? { again: 0 } : undefined;
  },
});
