/** Holds an answer against what the reference of the API says about it. */
import { randomUUID } from "node:crypto";
import { sql } from "../lib/core/db.ts";
import { forgetSite } from "../lib/core/sites.ts";
import type { Field, Fields } from "../lib/docs/answers.ts";
import { CHANGES } from "../lib/docs/changing.ts";

/** Steps with everything that one can hold. */
export const STEPS = [{ page: "/pricing", match: "ends", host: "example.com", label: "Looked at the prices" }, { event: "left", absent: true }, { event: "signup_completed", filters: [{ key: "plan", op: "is", value: "pro" }] }];
/**
 * Makes a site ready for the example of a change. What is deleted or switched has to be there, no two segments and no two funnels
 * have the same name, and only an event that came once can be named. A funnel is asked for by its id, which is that of the example.
 */
export async function before(name: string, siteId: string, make: (name: string, body: Record<string, unknown>) => Promise<unknown>): Promise<void> {
  if (name.endsWith("_event")) { await sql("delete from frondsight.event_names where site_id = $1", [siteId]); await sql("insert into frondsight.events (site_id, ts, name, source) values ($1, now(), 'demo_booked', 'server')", [siteId]); if (name === "hide_event") await make("name_event", CHANGES.name_event.send); return; }
  if (name === "leave_out" || name === "remove_visits" || name === "delete_events" || name === "delete_payments") {
    // What stands in the example has to fit, and the last removal has to be over.
    const at = "2026-05-04T10:00:00Z", visit = randomUUID(); await sql("update frondsight.sites set name = 'Acme', left_out = '{}', removing = null where id = $1", [siteId]); forgetSite(siteId);
    for (const table of ["events", "sessions"]) await sql(`delete from frondsight.${table} where site_id = $1 and ${table === "events" ? "ts" : "started_at"} < '2026-05-06'`, [siteId]);
    await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, entry_path, exit_path, channel, referrer_host) values ($1, $2, 'fake', $3, $3, 1, '/', '/', 'Referral', 'spam.example')", [visit, siteId, at]);
    for (const [event, session] of [["$pageview", visit], ["button_tested", null]]) await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, path) values ($1, $2, $3, 'browser', 'fake', $4, '/')", [siteId, at, event, session]);
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency, dedupe_key) values ($1, $2, 'payment_received', 'server', 20, 'EUR', 's:test')", [siteId, at]);
    return;
  }
  // The note that is changed or deleted is there, and the one that is added is not.
  if (name.endsWith("_note")) {
    await sql("delete from frondsight.notes where id = 12 or (site_id = $1 and body = 'Version 2.4')", [siteId]);
    if (name !== "add_note") await sql("insert into frondsight.notes (id, site_id, at, kind, body, link, made_by) overriding system value values (12, $1, now(), 'release', 'Version 2.4', 'https://example.com/changes', 'key')", [siteId]);
    return;
  }
  if (/_funnels?$/.test(name)) {
    await sql("delete from frondsight.funnels where site_id = $1", [siteId]); if (name === "save_funnel") return; const { ids } = CHANGES.order_funnels.send as { ids: string[] };
    for (const [i, id] of ids.toReversed().entries()) await sql("insert into frondsight.funnels (id, site_id, name, entity, window_hours, steps, position) values ($1, $2, $3, 'mixed', 720, $4, $5)", [id, siteId, i ? "Other" : "Pricing to payment", JSON.stringify(i ? STEPS : CHANGES.save_funnel.send.steps), i]);
    return;
  }
  if (name.endsWith("_share")) {
    await sql("delete from frondsight.shares where site_id = $1 or id = $2", [siteId, CHANGES.end_share.send.id]);
    if (name !== "make_share") await sql("insert into frondsight.shares (id, site_id, name, shows) values ($1, $2, 'Investors', '{web,sources}')", [CHANGES.end_share.send.id, siteId]);
    return;
  }
  if (name === "save_alert" || name === "save_delivery") return;
  const first = name === "save_segment" ? "delete_segment" : name === "delete_segment" ? "save_segment" : "save_alert"; await make(first, CHANGES[first].send);
}

/** Goes through an answer with what is said about it. `seen` collects the paths that had something in them. */
export function odd(value: any, fields: Fields, path: string, seen: Set<string>): string[] {
  const out: string[] = [];
  for (const name of Object.keys(value)) if (!(name in fields)) out.push(`${path}.${name} has no sentence: ${JSON.stringify(value[name])?.slice(0, 80)}`);
  for (const [name, field] of Object.entries(fields)) {
    const here = `${path}.${name}`, one = value[name];
    if (one === undefined) { if (!field.sometimes) out.push(`${here} is not there`); continue; }
    if (one === null) { if (!field.empty) out.push(`${here} is null`); continue; }
    seen.add(here); out.push(...wrong(one, field, here, seen));
  }
  return out;
}
const PLAIN: Record<string, (value: unknown) => boolean> = {
  number: value => typeof value === "number", text: value => typeof value === "string" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(value), "true or false": value => typeof value === "boolean",
  moment: value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value), day: value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value),
};
/** What a field can hold, when its sentence names all of it: "`Desktop`, `Mobile` or `Tablet`." Null when it leaves something open, as with "such as", or says something about some of them only. */
export function named(says: string): ((value: string) => boolean) | null {
  const sentences = says.split(/(?<=[\w`])[.](?: |$)/), one = (part: string) => /^`([^`]+)`(?= (?:for|when|while|if|where|in|of|on|by|to) |$)/.exec(part)?.[1], told = (sentence: string) => /^`([^`]+)`: /.exec(sentence)?.[1];
  const lists = sentences.map(sentence => sentence.replace(/^.*?: (?=`)/, "").split(/, (?:or |and )?|(?<=`) or (?=`)/).filter(part => !part.startsWith("which ")).map(one));
  const values = lists.find(list => list.length > 1 && list.every(Boolean)) ?? sentences.map(told).filter(Boolean);
  // A number in it stands for any.
  return values.length > 1 ? value => values.some(one => one!.replace(/\d+/g, "1") === value.replace(/\d+/g, "1")) : null;
}
function wrong(value: any, field: Field, here: string, seen: Set<string>): string[] {
  const right = named(field.says), strange = right && [value].flat().filter(one => typeof one === "string" && !right(one));
  if (strange?.length) return [`${here} is ${JSON.stringify(strange[0]).slice(0, 60)}, and its sentence does not name that: ${field.says.slice(0, 120)}`];
  if (field.kind === "object") return value && typeof value === "object" && !Array.isArray(value) ? (field.of ? odd(value, field.of, here, seen) : []) : [`${here} is no object`];
  if (field.kind !== "list") return PLAIN[field.kind](value) ? [] : [`${here} is not a ${field.kind}: ${JSON.stringify(value).slice(0, 60)}`];
  if (!Array.isArray(value)) return [`${here} is no list`];
  return value.flatMap(one => (one === null ? (field.holes ? [] : [`${here} has a null in it`]) : field.of ? odd(one, field.of, here, seen) : PLAIN[field.each!](one) ? [] : [`${here} holds something that is not a ${field.each}: ${JSON.stringify(one).slice(0, 60)}`]));
}
/** The path of every field that has a sentence. */
export const paths = (fields: Fields, path: string): string[] => Object.entries(fields).flatMap(([name, field]) => [`${path}.${name}`, ...(field.of ? paths(field.of, `${path}.${name}`) : [])]);
