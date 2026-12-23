import { runSoon } from "../chores/soon.ts";
import { sql, tx } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import type { Rule } from "./rules.ts";
import { holdAlerts, put } from "./put.ts";
import { placesFor, waysOf } from "./where.ts";
import { tellSite } from "./tell.ts";

/** Something stopped working, made-up visits came in a rush, or an account became likely to pay. */
export type Raised = "broken" | "shield" | "likely";
const RULES = "select * from frondsight.alert_rules where site_id = $1 and kind = $2 and enabled order by created_at, id";
const rulesOf = (site: Site, kind: Raised) => sql<Rule>(RULES, [site.id, kind]);

/** Whether anybody would hear of it, for whoever would rather come back later than leave it unheard. */
export async function heard(site: Site, kind: Raised): Promise<boolean> {
  const [rules, ways] = await Promise.all([rulesOf(site, kind), waysOf(site)]);
  return rules.length ? rules.some(rule => placesFor(ways, rule.to_whom).places.length) : kind === "broken" && placesFor(ways).places.length > 0;
}

/**
 * For the parts that notice something by themselves. `key` names the occasion, and nobody hears of the same one twice. What is
 * broken is told to whoever gets the messages of the site, unless a rule says something else. The other two are only told by a rule.
 */
export async function raise(site: Site, kind: Raised, { key, subject, lines, path, label }: { key: string; subject: string; lines: string[]; /** The page of this install that shows it. */ path: string; /** What its link is called. */ label?: string }): Promise<void> {
  if (kind !== "broken" && !(await rulesOf(site, kind)).length) return;
  const ways = await waysOf(site), told = await tx(async db => {
    await holdAlerts(db, site.id);
    // Asked for again, because nobody can take one away from here on.
    const rules = (await db.query(RULES, [site.id, kind])).rows as unknown as Rule[];
    // The occasion stands there once, whichever rules there are now or later.
    if (!(await db.query("insert into frondsight.sent (site_id, kind, key, place, delivered_at, try_at) values ($1, $2, $3, 'raised', now(), null) on conflict do nothing", [site.id, kind, key])).rowCount) return false;
    if (!rules.length) await tellSite(db, site, ways, { kind, key: `${kind}:${key}`, about: { type: "message", path, message: { subject, intro: lines.join("\n"), lines: [] } }, label });
    for (const rule of rules) await put(db, site, rule, [{ key, said: { type: `alert.${kind}`, path, event: subject, facts: { rule: { id: rule.id, name: rule.name }, event: subject, lines }, words: { subject, body: lines.join("\n"), ready: true } } }], placesFor(ways, rule.to_whom), { alone: true });
    return true;
  });
  if (told) await runSoon("messages", null);
}
