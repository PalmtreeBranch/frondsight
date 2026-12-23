import { isUuid, one, Params, sql, tx, type Queryable, type Row } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { count, several } from "../format.ts";
import { looksPersonal } from "../ingest/privacy.ts";
import type { By } from "../reports/types.ts";
import type { Viewer } from "../share/view.ts";
import { linkIsPersonal, linkOf, serviceAt, SERVICES, serviceOf, titleOf, type Linked } from "./links.ts";
import { withNumber } from "./sources/bluesky.ts";
import { guarded, instant, line } from "./texts.ts";
import { isKind, KINDS, TEXT, type Found, type MadeBy, type Note, type NoteKind, type SourceKind } from "./types.ts";

/**
 * Writes, changes, hides, deletes and reads notes. Every source comes in through `saveFound`, and everybody else through
 * `addNote`, so both know the same doubles: a build that runs twice, a message that is sent again, a post that three searches
 * find, and a link that somebody pasted before.
 */

/** So many notes of a site are kept, and so many a day come in by themselves. Strangers decide how often they write about somebody. */
export const PER_SITE = 5_000, PER_DAY = 100;
/**
 * What is left of a note that somebody deleted: its key and nothing to read. Without it the next search would bring it back, and
 * so would a message that is sent again.
 */
const GONE = "n.hidden and n.body = '' and n.link is null";
/** One at a time for a site, or two that find the same post at the same moment would both count it and both make room. */
const inTurn = (db: Queryable, siteId: string) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`notes:${siteId}`]);

/** A key is kept as a number that nobody can turn back into words, so what stays of a deleted note names nobody. */
const keyed = (what: string) => sha256(what);
/** What tells a note from every other one. Null when nothing does. */
function keyOf({ kind, own, linked, text, at }: { kind: NoteKind; own?: string | null; linked: Pick<Linked, "link" | "post"> | null; text: string; /** Only when somebody said it. */ at?: Date | null }): string | null {
  if (own) return keyed(`own:${own}`);
  // Two notes of one's own can lead to the same page. Two mentions of the same post are one.
  if (linked && (linked.post || kind !== "note")) return keyed(`link:${linked.link}`);
  return at && kind !== "note" ? keyed(`text:${at.toISOString()}|${text}`) : null;
}

/** What somebody gives for a note, not looked at yet. */
export interface NoteInput {
  text?: unknown; link?: unknown; /** One of KINDS. Without it a link to a post is a mention, and everything else a note. */ kind?: unknown;
  /** YYYY-MM-DD and HH:MM, both in the time zone of the site. A day alone is a note about the whole day. */ day?: unknown; time?: unknown;
  /** A moment in place of both: seconds since 1970, or a text such as 2026-12-24T09:30:00Z. */ at?: unknown;
  /** Up to 128 characters that whoever sends it made up, so sending it twice makes one note. */ key?: unknown;
  /** The id of the saved campaign link that the post holds, so its visitors can be told from all others. */ linkId?: unknown;
}
interface When { day: string | null; time: string | null; at: Date | null }
const YEAR = 366 * 86_400_000;

function dateIn(value: unknown): string {
  const [text, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value)) ?? [], at = text ? new Date(Date.UTC(+year, +month - 1, +day)) : null;
  if (!at || at.toISOString().slice(0, 10) !== text) throw new Error("Write the day as a date, such as 2026-12-24.");
  reachable(at);
  return text!;
}
const reachable = (at: Date) => { if (at.getUTCFullYear() < 2000 || at.getTime() > Date.now() + YEAR) throw new Error("A note can be about a day from the year 2000 on, and at most a year ahead."); };
/** Day and time, or a moment. A moment without a time zone is one in the time zone of the site. Null when nothing was said. */
function whenIn({ day, time, at }: NoteInput, zone: string): When | null {
  if (at !== undefined && at !== null && at !== "") {
    const [, date, clock] = (typeof at === "string" && /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(at.trim())) || [];
    if (date) return whenIn({ day: date, time: clock }, zone);
    const moment = instant(at, zone);
    if (!moment) throw new Error("Write the time as 2026-12-24T09:30:00Z, or as seconds since 1970.");
    reachable(moment);
    return { day: null, time: null, at: moment };
  }
  if (day === undefined || day === null || day === "") { if (time) throw new Error("A time needs a day."); return null; }
  if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(time))) throw new Error("Write the time as hours and minutes, such as 09:30.");
  return { day: dateIn(day), time: time ? String(time) : null, at: null };
}
function textIn(value: unknown, most: number, guard: boolean): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error("The text of a note is a line of words.");
  const text = line(value, value.length), long = value.replace(/\s+/g, " ").trim().length;
  if (long > most) throw new Error(`A note has room for ${most} characters, and this one has ${count(long)}.`);
  if (guard && looksPersonal(text)) throw new Error("A note cannot hold a mail address or a telephone number. Say what happened, and leave out who.");
  return text;
}
/** The address that somebody pasted, in the form that names nobody. */
async function linkIn(value: unknown, guard: boolean): Promise<Linked | null> {
  if (value === undefined || value === null || value === "") return null;
  const text = typeof value === "string" ? value.trim() : "", linked = linkOf(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  if (!linked || !linked.link.split("/")[2].includes(".") && !linked.link.includes("//localhost")) throw new Error("The link has to be an address, such as https://example.com/post.");
  if (guard && linkIsPersonal(linked)) throw new Error("This link holds a mail address or a telephone number. Leave that part out.");
  if (!linked.named) return linked;
  const link = await withNumber(linked.named).catch(() => { throw new Error("Bluesky did not answer, so this link could not be checked. Try again in a moment."); });
  if (!link) throw new Error("Bluesky does not show this post to everybody, or it is gone.");
  return { ...linked, link, named: undefined };
}
function kindIn(value: unknown, linked: Linked | null): NoteKind {
  if (value === undefined || value === null || value === "") return linked?.post ? "mention" : "note";
  if (!isKind(value) || value === "source") throw new Error("A note is a note, a release, a commit or a mention.");
  return value;
}
const ownKey = (value: unknown) => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number" || String(value).length > 128) throw new Error("A key has 1 to 128 characters.");
  return String(value);
};
async function linkIdIn(site: Site, value: unknown): Promise<string | null> {
  if (value === undefined || value === null || value === "") return null;
  if (!isUuid(value) || !await one("select 1 from frondsight.links where site_id = $1 and id = $2", [site.id, value])) throw new Error("This saved link is not there any more.");
  return value;
}

/** The moment and the day that the two columns hold, from what was said. The database counts, because it knows every change to summer time. */
const DAY = "case when $3::text is null and $4::timestamptz is null then $2::date end", AT = "coalesce($4::timestamptz, ($2::date + $3::time) at time zone $5)";
const whenValues = (site: Site, { day, time, at }: When) => [day, time, at, site.timezone];

const MADE: Record<By["kind"], MadeBy> = { member: "person", key: "key", app: "app" };
const viewerOf = (by: By): Pick<Viewer, "kind" | "people"> => (by.kind === "member" ? { kind: "member", people: true } : { kind: "key" });
/**
 * Writes a note that somebody wants to have. `added` is false when it was there already, and then that one comes back, or null
 * when somebody deleted it. Whoever writes down by hand what was deleted or hidden before wants it back, a program that sends
 * its message again does not. What is wrong with the input is thrown as a sentence.
 */
export async function addNote(site: Site, input: NoteInput, by: By): Promise<{ note: Note | null; added: boolean }> {
  const person = by.kind === "member", text = textIn(input.text, person ? TEXT.person : TEXT.other, site.privacy_guard), linked = await linkIn(input.link, site.privacy_guard);
  if (!text && !linked) throw new Error("Say what happened, or paste a link.");
  const kind = kindIn(input.kind, linked), said = whenIn(input, site.timezone) ?? (linked?.at ? { day: null, time: null, at: linked.at } : null), own = ownKey(input.key), linkId = await linkIdIn(site, input.linkId);
  const when = said ?? (person ? { day: null, time: null, at: null } : { day: null, time: null, at: new Date() }), key = keyOf({ kind, own, linked, text, at: said?.at });
  const { id, added } = await tx(async db => {
    await inTurn(db, site.id);
    const made = { made_by: MADE[by.kind], member_id: person ? by.id : null }, link = linked?.link ?? null;
    // Without a word about the day it is today, where the site is.
    if (!when.day && !when.at) when.day = (await db.query("select (now() at time zone $1)::date::text as day", [site.timezone])).rows[0].day;
    if (key) {
      const there: Row | undefined = (await db.query("select n.id, n.hidden from frondsight.notes n where n.site_id = $1 and n.key = $2", [site.id, key])).rows[0];
      if (there && !(person && there.hidden)) return { id: there.id as number, added: false };
      if (there) await db.query("delete from frondsight.notes where site_id = $1 and id = $2", [site.id, there.id]);
    } else {
      // Nothing tells it from others, so whoever presses twice, or tries again after a silence, is known by the time that passed.
      const { rows: [twice] } = await db.query(`select n.id from frondsight.notes n where n.site_id = $1 and n.key is null and n.created_at > now() - interval '10 minutes' and n.kind = $6 and n.body = $7 and n.link is not distinct from $8
        and (not $9 or (n.day is not distinct from ${DAY} and n.at is not distinct from ${AT})) order by n.id desc limit 1`, [site.id, ...whenValues(site, when), kind, text, link, !!said || person]);
      if (twice) return { id: twice.id as number, added: false };
    }
    if (!await room(db, site.id, 1)) throw new Error(`This site has ${count(PER_SITE)} notes that people wrote, and room for no more. Delete some that nobody needs.`);
    const { rows } = await db.query(`insert into frondsight.notes (site_id, day, at, kind, body, link, key, made_by, member_id, link_id) values ($1, ${DAY}, ${AT}, $6, $7, $8, $9, $10, $11, $12) returning id`,
      [site.id, ...whenValues(site, when), kind, text, link, key, made.made_by, made.member_id, linkId]);
    return { id: rows[0].id as number, added: true };
  });
  return { note: await noteById(site, id, viewerOf(by)) ?? null, added };
}

/** Makes room for some more, and says for how many. What came in by itself goes first, the oldest before the others. */
async function room(db: Queryable, siteId: string, more: number): Promise<number> {
  const over = (await db.query(`select count(*) as n from frondsight.notes n where n.site_id = $1 and not (${GONE})`, [siteId])).rows[0].n + more - PER_SITE;
  if (over <= 0) return more;
  const { rowCount } = await db.query(`delete from frondsight.notes where id in (select n.id from frondsight.notes n where n.site_id = $1 and n.made_by in ('source', 'self') and not (${GONE}) order by coalesce(n.at, n.day::timestamp at time zone 'UTC'), n.id limit $2)`, [siteId, over]);
  return Math.max(0, more - over + (rowCount ?? 0));
}

/**
 * Changes what is named and leaves the rest. Null or "" takes a link or a time away. Undefined when there is no such note.
 *
 * New words belong to whoever wrote them. So those that somebody here put on a post that a search had found stay when the post
 * goes, and nobody takes the words of an assistant for those of a person.
 */
export async function changeNote(site: Site, id: number, input: Omit<NoteInput, "key">, by: By): Promise<Note | undefined> {
  const there = await noteById(site, id);
  if (!there) return undefined;
  const text = input.text === undefined ? there.text : textIn(input.text, by.kind === "member" ? Math.max(TEXT.person, there.text.length) : TEXT.other, site.privacy_guard), author = text && text !== there.text ? MADE[by.kind] : null;
  const linked = input.link === undefined ? (there.link ? linkOf(there.link) : null) : await linkIn(input.link, site.privacy_guard), link = linked?.link ?? null;
  if (!text && !link) throw new Error("Say what happened, or paste a link.");
  const kind = input.kind === undefined ? there.kind : kindIn(input.kind, linked), linkId = input.linkId === undefined ? there.linkId : await linkIdIn(site, input.linkId);
  // A time alone moves the note within its day.
  const said = whenIn({ ...input, day: input.day ?? (input.time !== undefined ? there.day : undefined) }, site.timezone);
  const before = keyOf({ kind: there.kind, linked: there.link ? linkOf(there.link) : null, text: "" }), after = keyOf({ kind, linked, text: "" });
  await tx(async db => {
    await inTurn(db, site.id);
    const { rows: [row] } = await db.query("select n.key from frondsight.notes n where n.site_id = $1 and n.id = $2", [site.id, id]);
    // The key that a program gave stays, so it still knows its own note. One that came from the link goes with the link.
    const key = row?.key && row.key !== before ? row.key : after;
    if (key && key !== row?.key) {
      const { rows: [other] } = await db.query(`select n.id, (${GONE}) as gone from frondsight.notes n where n.site_id = $1 and n.key = $2 and n.id <> $3`, [site.id, key, id]);
      if (other && !other.gone) throw new Error("There is a note about this post already.");
      if (other) await db.query("delete from frondsight.notes where site_id = $1 and id = $2", [site.id, other.id]);
    }
    await db.query("update frondsight.notes set body = $3, link = $4, kind = $5, link_id = $6, key = $7, made_by = coalesce($8, made_by), member_id = case when $8::text is null then member_id else $9::uuid end where site_id = $1 and id = $2",
      [site.id, id, text, link, kind, linkId, key, author, by.kind === "member" ? by.id : null]);
    if (said) await db.query(`update frondsight.notes set day = ${DAY}, at = ${AT} where site_id = $1 and id = $6`, [site.id, ...whenValues(site, said), id]);
  });
  return noteById(site, id, viewerOf(by));
}

/** Takes a note out of every chart, for good or until somebody shows it again. What came in by itself does not come in again. */
export const hideNote = async (site: Site, id: number, hidden = true) => (await sql(`update frondsight.notes n set hidden = $3 where n.site_id = $1 and n.id = $2 and not (${GONE}) returning n.id`, [site.id, id, hidden])).length > 0;

const EMPTY = "hidden = true, body = '', link = null, word = null, link_id = null, member_id = null, day = (now() at time zone 'UTC')::date, at = null";
/** Deletes a note with its words and its link. Of one that could come in again only its key stays. */
export async function deleteNote(site: Site, id: number): Promise<boolean> {
  return tx(async db => {
    await inTurn(db, site.id);
    const { rowCount } = await db.query(`update frondsight.notes n set ${EMPTY} where n.site_id = $1 and n.id = $2 and n.key is not null and not (${GONE})`, [site.id, id]);
    // Keys are small, but nothing grows without an end.
    if (rowCount) await db.query(`delete from frondsight.notes where id in (select n.id from frondsight.notes n where n.site_id = $1 and ${GONE} order by n.created_at desc, n.id desc offset $2)`, [site.id, PER_SITE]);
    return !!rowCount || !!(await db.query("delete from frondsight.notes n where n.site_id = $1 and n.id = $2 and n.key is null", [site.id, id])).rowCount;
  });
}

/**
 * A post is gone, so nothing leads there any more, on no site. What a source had found goes with it, and so does the note of
 * somebody here who had only pasted the link. What they wrote about it themselves stays theirs. Says how many notes went.
 */
export const forgetPost = async (link: string) => (await sql<{ gone: boolean }>(`with had as (update frondsight.notes n set link = null, link_id = null where n.link collate "C" = $1 and n.made_by not in ('source', 'self') and n.body <> '' returning false as gone),
    went as (update frondsight.notes n set ${EMPTY} where n.link collate "C" = $1 and (n.made_by in ('source', 'self') or n.body = '') returning true as gone) select gone from had union all select gone from went`, [link])).filter(({ gone }) => gone).length;

/** A source of notes, as far as this file has to know it. */
export interface From { id: string }
/**
 * Stores what a source found, or what FrondSight noticed itself, and says how much of it was new and how much was left out
 * because there was too much. What is there already, was hidden or was deleted stays as it is. `past` is for the first look
 * back, which the limit for a day does not count. Of X nothing but the link is stored, whoever hands it in.
 */
export async function saveFound(site: Site, from: From | null, found: (Found | Omit<Found, "kind"> & { kind: "source" })[], { now = new Date(), past = false } = {}): Promise<{ added: number; left: number }> {
  const rows = new Map<string, Row>();
  for (const one of found.slice(0, 1_000)) {
    const linked = one.link ? linkOf(one.link, now.getTime()) : null, kept = linked && !linked.named && !(site.privacy_guard && linkIsPersonal(linked)) ? linked : null, text = linked?.service.id === "x" ? "" : guarded(line(one.text), site.privacy_guard);
    if (!text && !kept) continue;
    // A clock over there can be wrong, but nothing that was sent has yet to happen.
    const said = one.at && one.at.getUTCFullYear() >= 2000 ? (one.at > now ? now : one.at) : null, key = keyOf({ kind: one.kind, own: one.key, linked: kept, text, at: said });
    rows.set(key ?? `${one.kind}|${text}|${kept?.link}`, { key, kind: one.kind, body: text, link: kept?.link ?? null, word: one.word ? guarded(line(one.word, 60), site.privacy_guard) || null : null, at: said ?? now });
  }
  if (!rows.size) return { added: 0, left: 0 };
  return tx(async db => {
    await inTurn(db, site.id);
    const { rows: known } = await db.query("select n.key from frondsight.notes n where n.site_id = $1 and n.key = any($2)", [site.id, [...rows.values()].flatMap(({ key }) => key ?? [])]), there = new Set(known.map(({ key }) => key));
    const { rows: recent } = await db.query("select n.kind, n.body, n.link from frondsight.notes n where n.site_id = $1 and n.key is null and n.created_at > now() - interval '10 minutes'", [site.id]), twice = new Set(recent.map(({ kind, body, link }) => `${kind}|${body}|${link ?? undefined}`));
    // The newest first, so when there is too much, what is left out is the oldest.
    const fresh = [...rows].filter(([name, { key }]) => (key ? !there.has(key) : !twice.has(name))).map(([, row]) => row).sort((a, b) => b.at - a.at);
    const day = now.toISOString().slice(0, 10), came = past ? 0 : (await db.query("select coalesce(sum((s.state->'came'->>'n')::int), 0) as n from frondsight.note_sources s where s.site_id = $1 and s.state->'came'->>'day' = $2", [site.id, day])).rows[0].n;
    const most = past ? PER_DAY : Math.max(0, PER_DAY - came), chosen = fresh.slice(0, await room(db, site.id, Math.min(most, fresh.length))), left = fresh.length - chosen.length;
    if (chosen.length) await db.query(`insert into frondsight.notes (site_id, source_id, made_by, at, kind, body, link, key, word) select $1, $2, $3, x.at, x.kind, x.body, x.link, x.key, x.word from jsonb_to_recordset($4::jsonb) as x (at timestamptz, kind text, body text, link text, key text, word text)`,
      [site.id, from?.id ?? null, from ? "source" : "self", JSON.stringify(chosen)]);
    if (from && (chosen.length || left)) await db.query(`update frondsight.note_sources s set last_at = case when $3 > 0 then now() else s.last_at end,
      state = case when $5 then s.state else s.state || jsonb_build_object('came', jsonb_build_object('day', $2::text, 'n', $3 + case when s.state->'came'->>'day' = $2 then (s.state->'came'->>'n')::int else 0 end, 'left', $4 + case when s.state->'came'->>'day' = $2 then (s.state->'came'->>'left')::int else 0 end)) end where s.id = $1`, [from.id, day, chosen.length, left, past]);
    return { added: chosen.length, left };
  });
}

/** What a viewer may see of notes, as a condition. Whoever has only a link sees what somebody here wrote down, and never what others wrote. */
export const mayRead = (viewer: Pick<Viewer, "kind">) => `not (${GONE})${viewer.kind === "share" ? " and not n.hidden and (n.kind = 'release' or n.kind = 'note' and n.made_by in ('person', 'key', 'app'))" : ""}`;
/** The moment a note is sorted by. One about a whole day stands at its beginning. `zone` is the place of the time zone among the values. */
export const momentOf = (zone: string) => `coalesce(n.at, n.day::timestamp at time zone ${zone})`;

const read = (zone: string, workspace: string) => `n.id, n.kind, coalesce(n.day, (n.at at time zone ${zone})::date) as day, n.at, n.body, n.link, n.made_by, n.word, n.hidden, n.link_id, n.created_at,
  (select s.kind from frondsight.note_sources s where s.id = n.source_id) as source,
  (select m.email from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id and p.workspace_id = ${workspace} where m.id = n.member_id) as author`;
function noteOf(row: Row, viewer: Pick<Viewer, "kind" | "people">): Note {
  const link = row.link as string | null, colleague = viewer.kind === "member" && viewer.people;
  return {
    id: row.id, kind: row.kind, day: row.day, at: row.at?.toISOString() ?? null, text: row.body, link, service: (serviceOf(link) ?? (row.kind === "source" && row.word ? serviceAt(row.word) : null))?.label ?? null, title: titleOf({ kind: row.kind, text: row.body, link }),
    by: row.made_by, author: colleague ? row.author : null, source: row.source as SourceKind | null, word: viewer.kind === "share" ? null : row.word, hidden: row.hidden, linkId: viewer.kind === "share" ? null : row.link_id, created: row.created_at.toISOString(),
  };
}

export interface NoteSearch {
  kinds?: readonly NoteKind[]; /** Words that stand in the text, in the link or in the word that found it. */ text?: string;
  /** One of SERVICES, or a host. */ service?: string; /** The id of a source. */ sourceId?: string;
  /** Days in the time zone of the site, both of them included. */ from?: string; to?: string;
  /** Only the hidden ones. Without it, only the others. */ hidden?: boolean;
  /** Where the last answer ended, from its `next`. */ after?: string; limit?: number;
}
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_(\d{1,15})$/;
/** Whether this is where a list of notes can have ended, for a page that finds it in its own address. */
export const isPlace = (value: unknown): value is string => typeof value === "string" && CURSOR.test(value);
const MASTODON = "^https?://[^/]+/(web/)?(@[^/]+|users/[^/]+/statuses|statuses)/[0-9]{15,20}$";

/** Notes, the newest first. `next` is there when there are more, and goes into `after`. */
export async function listNotes(site: Site, search: NoteSearch, viewer: Viewer): Promise<{ notes: Note[]; next: string | null }> {
  const params = new Params(), of = params.add(site.id), zone = params.add(site.timezone), limit = Math.min(1_000, Math.max(1, Math.floor(search.limit ?? 100))), where = [`n.site_id = ${of}`, mayRead(viewer)];
  where.push(search.hidden && viewer.kind !== "share" ? "n.hidden" : "not n.hidden");
  if (search.kinds) where.push(`n.kind = any(${params.add(search.kinds.filter(isKind))})`);
  if (search.text?.trim()) { const words = params.add(search.text.slice(0, 200).trim().toLowerCase()); where.push(`(position(${words} in lower(n.body)) > 0 or position(${words} in lower(coalesce(n.link, ''))) > 0 or position(${words} in lower(coalesce(n.word, ''))) > 0)`); }
  if (search.service) {
    const known = Object.hasOwn(SERVICES, search.service) ? SERVICES[search.service as keyof typeof SERVICES] : null, hosts = params.add(known?.hosts ?? [search.service.toLowerCase()]), host = "case when n.kind = 'source' then n.word else split_part(split_part(coalesce(n.link, ''), '/', 3), ':', 1) end";
    where.push(`(exists (select 1 from unnest(${hosts}::text[]) one where ${host} = one or right(${host}, length(one) + 1) = '.' || one)${known?.id === "mastodon" ? ` or n.link ~ ${params.add(MASTODON)}` : ""})`);
  }
  if (search.sourceId) where.push(isUuid(search.sourceId) ? `n.source_id = ${params.add(search.sourceId)}` : "false");
  const day = `coalesce(n.day, (n.at at time zone ${zone})::date)`;
  if (search.from) where.push(`${day} >= ${params.add(dateIn(search.from))}`);
  if (search.to) where.push(`${day} <= ${params.add(dateIn(search.to))}`);
  const [, since, id] = CURSOR.exec(search.after ?? "") ?? [];
  if (search.after && !since) throw new Error("This is not where a list of notes ended. Take it from the answer before.");
  if (since) where.push(`(${momentOf(zone)}, n.id) < (${params.add(since)}::timestamptz, ${params.add(Number(id))}::bigint)`);
  const rows = await sql(`select ${read(zone, params.add(site.workspace_id))}, to_char(${momentOf(zone)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as place from frondsight.notes n where ${where.join(" and ")} order by ${momentOf(zone)} desc, n.id desc limit ${limit + 1}`, params.values);
  const shown = rows.slice(0, limit), last = shown.at(-1);
  return { notes: shown.map(row => noteOf(row, viewer)), next: rows.length > limit && last ? `${last.place}_${last.id}` : null };
}

/** One note, as members see it, or undefined when there is none with this number here. */
export async function noteById(site: Site, id: number, viewer: Pick<Viewer, "kind" | "people"> = { kind: "member" }): Promise<Note | undefined> {
  if (!Number.isSafeInteger(id) || id < 1) return undefined;
  const row = await one(`select ${read("$3", "$4")} from frondsight.notes n where n.site_id = $1 and n.id = $2 and ${mayRead(viewer)}`, [site.id, id, site.timezone, site.workspace_id]);
  return row && noteOf(row, viewer);
}

/** How many notes there are of each kind, for the page of all notes and its filters. */
export async function countNotes(site: Site): Promise<Record<NoteKind, number> & { hidden: number }> {
  const rows = await sql<{ kind: NoteKind; hidden: boolean; n: number }>(`select n.kind, n.hidden, count(*) as n from frondsight.notes n where n.site_id = $1 and not (${GONE}) group by n.kind, n.hidden`, [site.id]);
  const all = { ...Object.fromEntries(Object.keys(KINDS).map(kind => [kind, 0])) as Record<NoteKind, number>, hidden: 0 };
  for (const { kind, hidden, n } of rows) all[hidden ? "hidden" : kind] += n;
  return all;
}
/** "3 notes, 1 release", for a mark that stands for several. */
export function namesOf(kinds: Partial<Record<NoteKind, number>>): string {
  return (Object.keys(KINDS) as NoteKind[]).filter(kind => kinds[kind]).map(kind => several(kinds[kind]!, KINDS[kind].toLowerCase())).join(", ");
}
