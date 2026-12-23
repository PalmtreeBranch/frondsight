import { isUuid, sql, tx, type Queryable } from "../core/db.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import { roomFor } from "../workspace/caps.ts";
import { dropRule } from "./due.ts";
import { checkWords } from "./fill.ts";
import { holdAlerts } from "./put.ts";
import { parseRule, titlesOf } from "./rules.ts";
import { toWhomOf, waysOf, type ToWhom, type Way } from "./where.ts";

/**
 * How an alert is saved, switched and taken away, for the form and for programs. Whatever changes one holds the messages of
 * the site for that moment, so nothing goes out for an alert that was switched off or changed a second ago.
 */
export interface Given {
  name?: unknown; kind?: unknown; config?: unknown;
  /** Words of one's own. Empty: ours. */ subject?: unknown; body?: unknown;
  /** The places, as `Way.place` writes them. Null: where all alerts of the site go. Left out: as it was. */ where?: unknown;
}
export type Read = ReturnType<typeof parseRule> & { subject: string | null; body: string | null; toWhom?: ToWhom };
const GONE = "This alert no longer exists.";
/** Which events a site waits for stands with the site, and the next one that comes in should know it. */
const change = async <T>(siteId: string, work: (db: Queryable) => Promise<T>): Promise<T> => { const done = await tx(work); forgetSite(siteId); return done; };

/** A person gets nothing that they could not read here themselves. Everything else sends numbers out, and needs the right to share. */
const isPerson = (place: string) => /^(mail|phone):(?!~)/.test(place);
/** What somebody sent, checked. */
export async function readRule(site: Site, given: Given, { share, ways }: { share: boolean; ways?: Way[] }): Promise<Read> {
  const rule = parseRule(given, { titles: await titlesOf(site.id), currency: site.currency }), subject = checkWords(given.subject, "subject") || null, body = checkWords(given.body, "text") || null;
  if (given.where === undefined) return { ...rule, subject, body };
  if (!share && Array.isArray(given.where) && given.where.some(place => typeof place !== "string" || !isPerson(place))) throw new Error("Only people can be chosen here. Whoever may share this site chooses channels and web addresses.");
  return { ...rule, subject, body, toWhom: toWhomOf(given.where, given.where === null ? [] : ways ?? await waysOf(site)) };
}

/** Adds an alert, or changes the one with this id. Returns its id. A new one is on, unless `on` says otherwise. */
export async function saveRule(site: Site, given: Given, { id, share = true, on = true }: { id?: unknown; share?: boolean; on?: boolean } = {}): Promise<string> {
  const rule = await readRule(site, given, { share }), values = [site.id, rule.name, rule.kind, JSON.stringify(rule.config), rule.awaits, rule.subject, rule.body, rule.toWhom ? JSON.stringify(rule.toWhom) : null];
  return change(site.id, async db => {
    if (id === undefined || id === null) {
      await roomFor("alerts", site.id, db);
      return (await db.query("insert into frondsight.alert_rules (site_id, name, kind, config, awaits, subject, body, to_whom, enabled) values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::jsonb, '{}'), $9) returning id", [...values, on])).rows[0].id as string;
    }
    if (!isUuid(id)) throw new Error(GONE);
    await holdAlerts(db, site.id);
    // One that is about something else now starts afresh, so it does not send a pile of messages about what matches its new form already.
    const { rows: [row] } = await db.query(`update frondsight.alert_rules r set name = $2, kind = $3, config = $4, awaits = $5, subject = $6, body = $7, to_whom = coalesce($8::jsonb, r.to_whom), created_at = case when old.same then r.created_at else now() end
      from (select id, kind = $3 and config = $4::jsonb as same from frondsight.alert_rules where site_id = $1 and id = $9 for update) old where r.id = old.id returning r.id, old.same`, [...values, id]);
    if (!row) throw new Error(GONE);
    // Whom it told already was told about something else.
    if (!row.same) await db.query("delete from frondsight.alert_firings where rule_id = $1", [id]);
    return row.id as string;
  });
}

/** Switching one on starts it afresh, so nothing that happened while it was off is sent. */
export const switchRule = (siteId: string, id: unknown, on: boolean): Promise<void> => change(siteId, async db => {
  await holdAlerts(db, siteId);
  const { rowCount } = await db.query("update frondsight.alert_rules set enabled = $3, created_at = case when $3 and not enabled then now() else created_at end where site_id = $1 and id = $2", [siteId, isUuid(id) ? id : null, on]);
  if (!rowCount) throw new Error(GONE);
  if (!on) await dropRule(siteId, id as string, "The alert was switched off before this could be sent.", db);
});
/** What it sent stays in the list, under the name that it had. */
export const removeRule = (siteId: string, id: unknown): Promise<void> => change(siteId, async db => {
  if (!isUuid(id)) return;
  await holdAlerts(db, siteId);
  await dropRule(siteId, id, "The alert was deleted before this could be sent.", db);
  await db.query("delete from frondsight.alert_rules where site_id = $1 and id = $2", [siteId, id]);
});

export interface Tally { /** How many messages arrived somewhere in the last thirty days. */ sent: number; last: Date | null }
/** For each alert of a site, by its id. A message to three places is one, and what only waits or failed is none. */
export async function tallies(siteId: string): Promise<Map<string, Tally>> {
  const rows = await sql<Tally & { rule: string }>("select rule_id as rule, count(distinct key)::int as sent, max(at) as last from frondsight.sent where site_id = $1 and rule_id is not null and delivered_at > now() - interval '30 days' and place not in ('raised', 'before') group by 1", [siteId]);
  return new Map(rows.map(({ rule, ...tally }) => [rule, tally]));
}
