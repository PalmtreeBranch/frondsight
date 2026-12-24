import { isUuid, sql, tx } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { creditFor, hasOthers, lay, sendNow } from "./due.ts";
import type { Part } from "./fill.ts";
import { holdAlerts } from "./put.ts";
import { raiseOff } from "./raise.ts";
import { placesFor, waysOf, type Way } from "./where.ts";
import type { Said } from "./words.ts";

/**
 * What the alerts and the summaries of a site sent, and what became of it at each place. The words stay for thirty days, and
 * the line itself for ninety.
 */
export const RESULTS = { sent: "Sent", waiting: "Waiting", failed: "Not sent", held: "Held back" } as const;
export type Result = keyof typeof RESULTS;
export interface Came { id: number; name: string; /** What sort of place it is, for whoever should not read the address of a colleague. */ sort: string; /** The same for a program, as `get_alerts` calls it. */ kind: string; state: Exclude<Result, "held">; at: Date | null; /** Why it did not arrive, or not yet. */ why: string | null; /** It was on its way there before. */ tried: boolean; /** It can be sent there once more. */ again: boolean }
export interface Message {
  key: string; at: Date; kind: string; rule: { id: string | null; name: string } | null; /** How many things it is about. */ events: number;
  account: string | null; /** What it says, or null once its words are gone. */ words: { subject: string; body: Part[]; lines: string[]; footer?: string; path: string } | null;
  /** It only says how many others were held back. */ held: boolean; places: Came[];
}
interface Row { id: string; key: string; place: string; kind: string; rule_id: string | null; rule: string | null; at: Date; delivered_at: Date | null; try_at: Date | null; last_error: string | null; attempts: number; events: number; account_id: string | null; about: Said | null; subject: string | null; body: string | null }
export interface Asked { rule?: string | null; /** Only what the summaries sent. */ summaries?: boolean; result?: Result | null; from?: Date; to?: Date; limit?: number; offset?: number; /** Only what is older than this one, for whoever reads on. */ after?: number }

const HAS: Record<Result, string> = { sent: "bool_or(s.delivered_at is not null)", waiting: "bool_or(s.delivered_at is null and s.try_at is not null)", failed: "bool_or(s.delivered_at is null and s.try_at is null and s.place <> 'before')", held: "bool_or(s.key ~ '(^|:)held:')" };
const SORTS: Record<string, string> = { slack: "Slack", mail: "Mail", hook: "Web address", phone: "Phone or browser", none: "Nowhere", before: "Where it went was not kept" };
const GONE: Record<string, string> = { ...SORTS, mail: "Somebody who is not here any more", phone: "Devices of somebody who is not here any more", hook: "A web address that was removed" };
const sortOf = (place: string) => place.split(":")[0], nameOf = (place: string, ways: Way[]) => ways.find(way => way.place === place)?.name ?? GONE[sortOf(place)] ?? place;
/** What sends messages without being an alert. `alerts` stands on what went to phones and web addresses before a message knew its alert. */
export const OTHERS: Record<string, string> = { alerts: "Message", weekly: "Summary of the week", monthly: "Summary of the month", broken: "Something stopped working", import: "History from another tool", erased: "An account was erased" }, SUMMARIES = ["weekly", "monthly"];
/** What stands in an address, as the page and the download read it. An alert that is not there is no alert, and never every alert. */
export const askedOf = ({ rule, result }: { rule?: string; result?: string }): { rule: string | null; summaries: boolean; result: Result | null } => ({ rule: isUuid(rule) ? rule : null, summaries: rule === "summaries", result: Object.hasOwn(RESULTS, result ?? "") ? (result as Result) : null });
const at = (id: unknown) => { const n = Number(id); return Number.isSafeInteger(n) && n > 0 ? n : null; };
/** Why something did not arrive can say whose mail it was, also in the words of a mail server. Only the addresses in `known` stay. */
export const unnamed = (why: string, known: string[] = []): string => why.replace(/[^\s"<>()]+@[^\s"<>()]+[^\s"<>().,;:]/g, (address, start: number) => (known.includes(address.toLowerCase()) ? address : start ? "this address" : "This address"));

/** The latest first. One message to three places is one line. */
export async function listSent(site: Site, { rule = null, summaries = false, result = null, from, to, limit = 50, offset = 0, after }: Asked = {}): Promise<{ rows: Message[]; total: number }> {
  const values = [site.id, rule, from ?? null, to ?? null, after ?? null, summaries ? SUMMARIES : null], where = "s.site_id = $1 and s.place <> 'raised' and ($2::uuid is null or s.rule_id = $2::uuid) and ($6::text[] is null or s.kind = any($6)) and ($3::timestamptz is null or s.at >= $3) and ($4::timestamptz is null or s.at < $4)";
  const found = await sql<{ key: string; total: number }>(`select key, count(*) over ()::int as total from (select s.key, min(s.at) as at, min(s.id) as id from frondsight.sent s where ${where} group by s.key having ${result ? HAS[result] : "true"} and ($5::bigint is null or (min(s.at), min(s.id)) < (select min(b.at), min(b.id) from frondsight.sent b where b.site_id = $1 and b.key = (select key from frondsight.sent where site_id = $1 and id = $5)))) m order by at desc, id desc limit ${Math.trunc(limit)} offset ${Math.trunc(offset)}`, values);
  if (!found.length) return { rows: [], total: 0 };
  const [rows, ways, named] = await Promise.all([sql<Row>(`select s.id, s.key, s.place, s.kind, s.rule_id, coalesce(r.name, s.rule) as rule, s.at, s.delivered_at, s.try_at, s.last_error, s.attempts, s.events, s.account_id, s.about, r.subject, r.body
    from frondsight.sent s left join frondsight.alert_rules r on r.id = s.rule_id where s.site_id = $1 and s.place <> 'raised' and s.key = any($2) order by s.id`, [site.id, found.map(row => row.key)]), waysOf(site), hasOthers(site)]);
  // Somebody who may not open the site any more is named nowhere, or an editor of this one site would learn who else is there.
  const byKey = Map.groupBy(rows, row => row.key), messages: Message[] = [], known = ways.filter(way => way.kind === "mail").map(way => way.name.toLowerCase());
  for (const { key } of found) {
    const all = byKey.get(key); if (!all) continue;
    // What went to a phone says less, so the words are taken from another place where there is one.
    const full = all.find(row => row.about?.went && !row.place.startsWith("phone:")) ?? all.find(row => row.about && !row.place.startsWith("phone:")) ?? all.find(row => row.about), [first] = all;
    messages.push({
      key, at: first.at, kind: first.kind, rule: first.rule ? { id: first.rule_id, name: first.rule } : null, events: first.events, account: all.find(row => row.account_id)?.account_id ?? null, held: /(^|:)held:/.test(key), words: full ? await wordsOf(site, full, named) : null,
      places: all.map(row => ({ id: Number(row.id), name: nameOf(row.place, ways), sort: ways.find(way => way.place === row.place)?.sort ?? SORTS[sortOf(row.place)] ?? row.place, kind: row.place === "before" ? "unknown" : sortOf(row.place), state: row.delivered_at ? "sent" : row.try_at ? "waiting" : "failed", at: row.delivered_at ?? row.try_at, why: row.last_error && unnamed(row.last_error, known), tried: row.attempts > 0, again: !!row.about && row.place !== "before" && (row.place === "none" || ways.some(way => way.place === row.place)) && !(row.place === "none" && row.about.held) } satisfies Came)),
    });
  }
  return { rows: messages, total: found[0].total };
}
async function wordsOf(site: Site, row: Row, named: boolean): Promise<Message["words"]> {
  const about = row.about!, { note } = lay(site, { ...row, about }, { named, credit: await creditFor(row.subject, row.body, about) });
  return { subject: note.subject, body: note.body ?? (note.intro ? [{ text: note.intro, filled: true }] : []), lines: note.lines.map(line => line.text), ...(note.footer ? { footer: note.footer } : {}), path: about.path ?? `/${encodeURIComponent(site.id)}` };
}
export const lastOf = (rows: Message[]) => rows.at(-1)?.places[0]?.id;

/**
 * Sends one message to one place once more. One that had nowhere to go goes to the places that are set up now. Returns what
 * came of it, or throws a sentence.
 */
export async function sendAgain(site: Site, given: unknown): Promise<{ ok: boolean; why?: string }> {
  const id = at(given), gone = "This message cannot be sent again. Its words are kept for 30 days.";
  if (!id) throw new Error(gone);
  if (!limits.connect.allow(limitKey(site))) throw new Error("That was a lot at once. Wait a minute, then try again.");
  const [row] = await sql<{ place: string; rule_id: string | null; to_whom: Record<string, never> | null }>("select s.place, s.rule_id, r.to_whom from frondsight.sent s left join frondsight.alert_rules r on r.id = s.rule_id where s.site_id = $1 and s.id = $2 and s.about is not null", [site.id, id]);
  if (!row) throw new Error(gone);
  let ids = [id];
  if (row.place === "none") {
    const { places, none } = placesFor(await waysOf(site), row.to_whom);
    if (!places.length) throw new Error(none);
    ids = await tx(async db => {
      await holdAlerts(db, site.id);
      const { rows } = await db.query(`insert into frondsight.sent (site_id, rule_id, rule, kind, key, place, account_id, event_id, about, events, at, try_at) select s.site_id, s.rule_id, s.rule, s.kind, s.key, p, s.account_id, s.event_id, s.about, s.events, s.at, now() + interval '1 minute'
        from frondsight.sent s, unnest($3::text[]) p where s.site_id = $1 and s.id = $2 on conflict do nothing returning id`, [site.id, id, places.map(way => way.place)]);
      await db.query("delete from frondsight.sent where site_id = $1 and id = $2 and place = 'none'", [site.id, id]);
      return rows.map(made => Number(made.id));
    });
  }
  const outcomes = await Promise.all(ids.map(one => sendNow(site, one))), failed = outcomes.find(one => one && one.state !== "sent");
  for (const one of outcomes) if (one?.off) await raiseOff(site, one.off);
  if (outcomes.every(one => !one)) throw new Error("This message is being sent right now. Load the page again in a moment.");
  return failed && failed.state !== "sent" ? { ok: false, why: failed.why } : { ok: true };
}

/** When the older webhook of Slack last took a message, and what was wrong when the latest one did not arrive. The newer addresses note that themselves. */
export async function slackLately(siteId: string): Promise<{ at: Date | null; error: string | null }> {
  const rows = await sql<{ delivered_at: Date | null; last_error: string | null }>("select delivered_at, last_error from frondsight.sent where site_id = $1 and place = 'slack' and attempts > 0 order by id desc limit 200", [siteId]);
  return { at: rows.find(row => row.delivered_at)?.delivered_at ?? null, error: rows[0] && !rows[0].delivered_at ? rows[0].last_error : null };
}
