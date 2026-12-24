import { raise } from "../alerts/raise.ts";
import { sql } from "../core/db.ts";
import { shieldOn, usualOf } from "../ingest/shield.ts";
import { mostOf } from "../alerts/traffic.ts";
import { clock, count } from "../format.ts";
import { ask, askOne } from "../query/ask.ts";
import type { Chore } from "./types.ts";

const HOUR = 3_600_000, WEEKS = 4;
interface State { day?: string; told?: string }

/** Says that the shield went on by itself, which it does in the middle of a page view, and works out once a night what each hour of a week usually brings. */
export const shield: Chore<State & Record<string, unknown>> = {
  id: "shield", everyMinutes: 60, sites: "select id from frondsight.sites where closed_at is null and shield = 'auto'",
  async run(site, { state, now }) {
    const since = site!.shield_since, day = now.toISOString().slice(0, 10), next: State = { ...state };
    if (since && shieldOn(site!, now) && state.told !== since.toISOString()) {
      next.told = since.toISOString();
      const { source } = await mostOf(site!, since);
      await raise(site!, "shield", { key: next.told, path: `/${encodeURIComponent(site!.id)}/settings?tab=exclusions`, label: "See spam protection", subject: `Fake visits arrive in a rush at ${site!.name}`,
        lines: [`Spam protection went on by itself and stays on until ${clock(site!.shield_until!, site!.timezone)}, and longer if the rush goes on. Real visitors are still counted.`, ...(source ? [source[0] === "Direct" ? `Most of the visits in the hour before came directly (${count(source[1])}).` : `Most of the visits in the hour before came from ${source[0]} (${count(source[1])}).`] : []), "Visits that were counted before it went on can be removed on the same page."] });
    }
    if (state.day !== day) {
      const end = Math.floor(now.getTime() / HOUR), first = (await askOne<{ at: Date | null }>(site!.id, "select min(started_at) as at from frondsight.sessions where site_id = $1", [site!.id]))?.at;
      const weeks = first ? Math.min(WEEKS, Math.floor((end * HOUR - first.getTime()) / (168 * HOUR))) : 0;
      const hours = weeks < 1 ? [] : await ask<{ hour: number; n: number }>(site!.id, "select floor(extract(epoch from started_at) / 3600)::int as hour, count(*)::int as n from frondsight.sessions where site_id = $1 and started_at >= $2 and started_at < $3 group by 1", [site!.id, new Date((end - weeks * 168) * HOUR), new Date(end * HOUR)]);
      await sql("update frondsight.sites set usual = $2 where id = $1 and usual is distinct from $2", [site!.id, usualOf(hours, weeks, end)]);
      next.day = day;
    }
    return { state: { ...next } };
  },
};
