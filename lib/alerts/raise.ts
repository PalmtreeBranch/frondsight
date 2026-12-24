import { runSoon } from "../chores/soon.ts";
import { sql, tx } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import type { Delivered } from "../hooks/hooks.ts";
import { adminsOf } from "../workspace/workspaces.ts";
import type { Rule } from "./rules.ts";
import { holdAlerts, put } from "./put.ts";
import { placesFor, waysOf, type Way } from "./where.ts";
import { tellSite } from "./tell.ts";
import { sayRaised } from "./words.ts";

/** Something stopped working, or made-up visits came in a rush. */
export type Raised = "broken" | "shield";
const RULES = "select * from frondsight.alert_rules where site_id = $1 and kind = $2 and enabled order by created_at, id";
const rulesOf = (site: Site, kind: Raised) => sql<Rule>(RULES, [site.id, kind]);

/** Whether anybody would hear of it, for whoever would rather come back later than leave it unheard. */
export async function heard(site: Site, kind: Raised): Promise<boolean> {
  const [rules, ways] = await Promise.all([rulesOf(site, kind), waysOf(site)]);
  return rules.length ? rules.some(rule => placesFor(ways, rule.to_whom).places.length) : kind === "broken" && placesFor(ways).places.length > 0;
}

/** The mails of those who can put it right, for what has to reach somebody although the site has no place left. */
async function adminsAmong(site: Site, ways: Way[]): Promise<Way[]> {
  const admins = new Set((await adminsOf(site.workspace_id)).map(({ id }) => `mail:${id}`));
  return ways.filter(way => admins.has(way.place)).map(way => ({ ...way, on: true }));
}

/**
 * For the parts that notice something by themselves. `key` names the occasion, and nobody hears of the same one twice. What is
 * broken is told to whoever gets the messages of the site, unless a rule says something else. The other one is only told by a rule.
 * With `orAdmins` the admins get a mail when none of these places is left.
 */
export async function raise(site: Site, kind: Raised, { key, subject, lines, path, label, orAdmins }: { key: string; subject: string; lines: string[]; /** The page of this install that shows it. */ path: string; /** What its link is called. */ label?: string; orAdmins?: boolean }): Promise<void> {
  if (kind !== "broken" && !(await rulesOf(site, kind)).length) return;
  const ways = await waysOf(site), admins = orAdmins ? await adminsAmong(site, ways) : [], told = await tx(async db => {
    await holdAlerts(db, site.id);
    // Asked for again, because nobody can take one away from here on.
    const rules = (await db.query(RULES, [site.id, kind])).rows as unknown as Rule[];
    // The occasion stands there once, whichever rules there are now or later.
    if (!(await db.query("insert into frondsight.sent (site_id, kind, key, place, delivered_at, try_at) values ($1, $2, $3, 'raised', now(), null) on conflict do nothing", [site.id, kind, key])).rowCount) return false;
    const nowhere = admins.length > 0 && !(rules.length ? rules : [null]).some(rule => placesFor(ways, rule?.to_whom).places.length), footer = nowhere ? { footer: `${site.name} has no other place for its messages, so this went to the admins.` } : {};
    if (nowhere || !rules.length) await tellSite(db, site, nowhere ? admins : ways, { kind, key: `${kind}:${key}`, about: { type: "message", path, message: { subject, intro: lines.join("\n"), lines: [], ...footer } }, label });
    else for (const rule of rules) await put(db, site, rule, [{ key, said: sayRaised(site, rule, kind, { subject, lines, path }) }], placesFor(ways, rule.to_whom), { alone: true });
    return true;
  });
  if (told) await runSoon("messages", null);
}

/** An address was switched off for good, whoever sent the message that found it out. Switched off, put right and switched off again is news every time, so the hour stands in the key. */
export const raiseOff = (site: Site, { key, subject, lines }: NonNullable<Delivered["off"]>): Promise<void> => raise(site, "broken", { key: `${key} ${new Date().toISOString().slice(0, 13)}`, subject, lines, path: `/${encodeURIComponent(site.id)}/settings?tab=notifications`, orAdmins: true });
