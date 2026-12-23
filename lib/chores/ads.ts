import { tellOnce, type Broken } from "../ads/broken.ts";
import { CLICK_DAYS, dropClickIds } from "../ads/conversions.ts";
import { META_CHORE, META_MEND, metaState, readMeta, type MetaState, type MetaWhy, type Reading } from "../ads/meta.ts";
import { afterTelling, metaQuiet, missedCosts, QUIET, type Listening } from "../ads/quiet.ts";
import type { Site } from "../core/sites.ts";
import { date } from "../format.ts";
import { standing } from "../workspace/standing.ts";
import type { Chore } from "./types.ts";

const DAY = 86_400_000, SOON = 14 * DAY, LATE = 3 * DAY, minutesTo = (at: Date, now: Date) => Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 60_000));
/** Of these the rest of the accounts may still come. */
const PART: ReadonlySet<MetaWhy> = new Set(["right", "currency", "wrong", "large"]);
/** What to tell about the connection to Meta, or nothing. */
export function metaTrouble({ problem, since, okAt, until, accounts }: MetaState, now: Date, zone: string): Broken | null {
  const go = { go: "sources?view=spend", label: "Open ad spend" }, heard = okAt ?? since;
  if (problem && (META_MEND.has(problem.why) || PART.has(problem.why))) return { key: `meta:${problem.why}`, subject: PART.has(problem.why) && accounts.filter(({ chosen }) => chosen).length > 1 ? "Some costs of Meta do not come" : "Costs of Meta have stopped", text: problem.text, ...go };
  if (problem && problem.why !== "choose" && heard && now.getTime() - heard.getTime() >= LATE) return { key: `meta:late:${heard.toISOString().slice(0, 10)}`, subject: okAt ? "Costs of Meta have stopped" : "Costs of Meta do not come", text: `${metaQuiet(okAt, heard, zone)} ${problem.text}`, ...go };
  if (until && until.getTime() - now.getTime() < SOON) return { key: `meta:until:${until.toISOString().slice(0, 10)}`, subject: "Costs of Meta will stop soon", text: `The token for Meta ends on ${date(until, zone)}. Make a new one as in step 7 and paste it before that, and the costs go on.`, ...go };
  return null;
}
const collects = async (site: Site) => (await standing(site.workspace_id)).collects;

export const adsChores: Chore[] = [
  {
    // The ids of clicks go after ninety days, and what is left of them when a site keeps them no more. The oldest one says whether there is anything to do.
    id: "ads", everyMinutes: 60, sites: `select s.id from frondsight.sites s where s.closed_at is null and (select v.started_at from frondsight.sessions v where v.site_id = s.id and v.click_ids is not null order by v.started_at limit 1)
      < case when s.keep_click_ids then now() - interval '${CLICK_DAYS} days' else 'infinity' end`,
    async run(site, { now }) { if (site && (await dropClickIds(site.id, { before: (site as Site & { keep_click_ids?: boolean }).keep_click_ids ? new Date(now.getTime() - CLICK_DAYS * DAY) : null })).left) return { again: 0 }; },
  },
  {
    // Meta is read in the night after a day is over, and in pieces when there is much. How long to wait stands with the connection.
    id: META_CHORE, everyMinutes: 60, outside: true, sites: "select o.site_id as id from frondsight.outside o where o.service = 'meta_ads'",
    async run(site, { state, now, signal }) {
      const before = site && await metaState(site.id);
      // Whoever may take in nothing may also ask Meta nothing. That is looked at again every hour.
      if (!before?.connected || !(await collects(site!))) return { state };
      let { reading, told } = state as { reading?: Reading | null; told?: string }, minutes: number | undefined;
      if (!before.next || before.next <= now) ({ reading, minutes } = await readMeta(site!, { reading, now, signal }));
      const found = await metaState(site!.id), wait = minutes ?? (found.next && found.next > now ? minutesTo(found.next, now) : 60), next = reading ? { reading } : {};
      // First everything that can be read right now, and then what to say about it.
      if (wait === 0) return { state: { ...next, ...(told ? { told } : {}) }, again: 0 };
      const { again = wait, ...rest } = await tellOnce(site!, told, metaTrouble(found, now, site!.timezone));
      return { state: { ...next, ...rest }, again: Math.min(wait, again) };
    },
  },
  {
    // What programs send every night, and suddenly not any more.
    id: QUIET, everyMinutes: 24 * 60, sites: "select distinct g.site_id as id from frondsight.signals g where g.kind = 'spend'",
    async run(site, { state, now }) {
      if (!site) return;
      const round = await missedCosts(site, state as Partial<Listening>, await collects(site), now), { told, again } = await tellOnce(site, undefined, round.broken);
      return { state: { ...(told ? afterTelling(site, round.state, now) : round.state) }, ...(again ? { again } : {}) };
    },
  },
];
