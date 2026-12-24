import { randomBytes } from "node:crypto";
import { mailFailed, plain, refused } from "../accounts/mails.ts";
import { one, sql, type Queryable } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { siteById, type Site } from "../core/sites.ts";
import { isOpenDemo } from "../demo/open.ts";
import { sendBefore, sendToHook, type Delivered } from "../hooks/hooks.ts";
import { nextTry } from "../hooks/outcome.ts";
import type { Note } from "../hooks/shapes.ts";
import { limits } from "../ingest/ratelimit.ts";
import { mailReady, sendMail, type Mail } from "../mail.ts";
import { placesCredit } from "../places/credit.ts";
import { tellPhones } from "../push/devices.ts";
import { standing } from "../workspace/standing.ts";
import { asJson, fill, fillLine, type Values } from "./fill.ts";
import { ERASED } from "./forget.ts";
import { raiseOff } from "./raise.ts";
import { STOPPABLE, stillWant, stopLink, type StopKind } from "./stops.ts";
import { addressBehind, type Way } from "./where.ts";
import { asStored, forPhone, LATE, type Said, type Went, type Words } from "./words.ts";

/** One message to one place. `subject` and `body` are the customer's own words, as they stand in the rule now. */
interface Row { id: string; rule_id: string | null; rule: string | null; kind: string; key: string; place: string; at: Date; /** It was there before, and somebody wants it once more. */ arrived: boolean; attempts: number; events: number; about: Said | null; subject: string | null; body: string | null }
type Tell = (site: Site, off: NonNullable<Delivered["off"]>) => Promise<unknown>;

/** Messages that come by themselves can wait a little when something has just happened somewhere. */
const SUMMARIES = ["weekly", "monthly", "morning"];
/** Whatever is due, for six sites at once and the longest waiting first. Says whether something is left when `signal` ends it. */
export async function sendDue(tellAdmins: Tell, signal?: AbortSignal): Promise<boolean> {
  // After a long stop or a restored backup, nobody wants to hear what was new days ago.
  await sql("update frondsight.sent set try_at = null, last_error = coalesce(last_error, 'It could not be sent within two days, so it was left out.'), about = case when kind = $1 then null else about end where try_at <= now() and at < now() - interval '2 days'", [ERASED]);
  const ids = (await sql("select site_id from frondsight.sent where try_at <= now() group by site_id order by bool_and(kind = any($1)), min(try_at) limit 300", [SUMMARIES])).map(row => row.site_id as string);
  const all = Promise.all(Array.from({ length: 6 }, async () => { for (let id; !signal?.aborted && (id = ids.shift());) {
    const site = await siteById(id);
    // Whoever has more than fits into one turn gets another one after the others.
    if (!(site && (await standing(site.workspace_id)).reports)) await drop(id); else if (await sendFor(site, tellAdmins)) ids.push(id);
  } }));
  // Whoever answers slowly ends by itself and notes how it went. Nobody else waits for that.
  await (signal ? Promise.race([all, new Promise<void>(end => { signal.addEventListener("abort", () => end(), { once: true }); })]) : all);
  if (signal?.aborted) all.catch(error => console.error("[frondsight] messages were not sent:", (error as Error).message));
  return ids.length > 0 || Boolean(signal?.aborted);
}
/** In how many minutes the next message is due, one minute at most. What followed within a minute is collected, and goes when that minute is over. */
export const nextDue = async (): Promise<number> => Math.min(1, Math.max(0, (await one<{ minutes: number | null }>("select extract(epoch from min(try_at) - now())::float8 / 60 as minutes from frondsight.sent where try_at is not null"))?.minutes ?? 1));
/** A message about a site that is closed or locked would lead to pages that nobody can open. */
const drop = (siteId: string) => sql("update frondsight.sent set try_at = null, last_error = 'The site was closed or locked.', about = null where site_id = $1 and try_at is not null", [siteId]);
/** Nothing more goes out for a rule that was switched off or taken away. */
export const dropRule = (siteId: string, ruleId: string, why: string, db: Queryable): Promise<unknown> => db.query("update frondsight.sent set try_at = null, last_error = $3 where site_id = $1 and rule_id = $2 and try_at is not null", [siteId, ruleId, why]);

const TURN = 12, HELD = "10 minutes", COLUMNS = "s.id, s.rule_id, s.rule, s.kind, s.key, s.place, s.at, s.delivered_at is not null as arrived, s.attempts, s.events, s.about";
/** Whoever takes a row holds it for ten minutes, so no second process sends it as well. A row that was tried, has no error and is due later is one that somebody holds. Twelve at twenty seconds each take four. Says whether there can be more. */
async function sendFor(site: Site, tellAdmins: Tell): Promise<boolean> {
  const rows = await sql<Row>(`update frondsight.sent s set attempts = s.attempts + 1, try_at = now() + interval '${HELD}', last_error = null from
      (select x.id, r.subject, r.body from frondsight.sent x left join frondsight.alert_rules r on r.id = x.rule_id where x.site_id = $1 and x.try_at <= now() order by x.kind = any($2), x.try_at, x.id limit ${TURN} for update of x skip locked) due
    where s.id = due.id returning ${COLUMNS}, due.subject, due.body`, [site.id, SUMMARIES]);
  const places = Map.groupBy(rows.sort((a, b) => Number(a.id) - Number(b.id)), row => row.place), named = await hasOthers(site);
  // The places at the same time, and what goes to one of them one after the other.
  await Promise.all([...places.values()].map(async all => { for (const row of all) {
    const sent = await attempt(site, row, named);
    if (sent.off) await tellAdmins(site, sent.off);
  } }));
  return rows.length === TURN;
}
/** Sends a row that somebody holds, and writes down how it went. The words as they went out stay for whoever wants to read them later, and a second try says the same as the first. */
async function attempt(site: Site, row: Row, named: boolean, asked?: boolean): Promise<Delivered> {
  const { sent, went } = await sendOne(site, row, { named, asked }), next = nextTry(sent, row.attempts);
  await sql("update frondsight.sent set delivered_at = case when $2 then now() else delivered_at end, try_at = $3, last_error = $4, about = case when kind = $6 and $3::timestamptz is null then null when $5::jsonb is null or about is null then about else about || jsonb_build_object('went', $5::jsonb) end where id = $1", [row.id, sent.state === "sent", next, sent.state === "sent" ? null : sent.why, went ? asStored(went) : null, ERASED]);
  return sent;
}
/** One message to one place once more, right now. Undefined when there is no such row, when its words are gone, or when it is being sent at this moment. */
export async function sendNow(site: Site, id: number): Promise<Delivered | undefined> {
  const [row] = await sql<Row>(`update frondsight.sent s set attempts = 1, try_at = now() + interval '${HELD}', last_error = null from (select x.id, r.subject, r.body from frondsight.sent x left join frondsight.alert_rules r on r.id = x.rule_id
      where x.site_id = $1 and x.id = $2 and x.about is not null and x.place not in ('none', 'raised', 'before') and (x.try_at is null or x.try_at <= now() or x.attempts = 0 or x.last_error is not null) for update of x skip locked) due
    where s.id = due.id returning ${COLUMNS}, due.subject, due.body`, [site.id, id]);
  return row && attempt(site, row, await hasOthers(site), true);
}

/** A message for every place but a phone, one for a phone, and the words in it that somebody can read later. */
interface Laid { note: Note; phone: Words; went?: Went }
interface How { /** Names where a region or a city is from. */ credit?: string; /** It goes out long after it happened, for the first time or once more. */ late?: "first" | "again"; /** The workspace has several sites, so the message says which one it is about. */ named?: boolean; /** Somebody wants to see what it looks like. */ test?: boolean; /** Somebody pressed a button and waits for the answer. */ asked?: boolean }
/** Whoever has several sites gets the messages of all of them in one mailbox. */
export const hasOthers = async (site: Pick<Site, "workspace_id">): Promise<boolean> => (await one<{ others: boolean }>("select count(*) > 1 as others from frondsight.sites where workspace_id = $1 and closed_at is null", [site.workspace_id]))!.others;

export function lay(site: Site, row: Pick<Row, "rule" | "kind" | "events" | "about" | "subject" | "body">, { credit, late, named, test }: How = {}): Laid {
  // An install that does not know its own address sends no links.
  const about = row.about ?? {} as Said, { went, message } = about, base = publicUrl(), url = base && base + (about.path ?? `/${site.id}`), whose = named && !/\{\{\s*site\s*\}\}/.test(`${row.subject} ${row.body}`) ? `Site: ${site.name}` : "", link = (label = "Open it in FrondSight") => (url ? { link: { label, url } } : {});
  const begin = test ? "Test: " : "";
  if (message) return { note: { ...message, subject: begin + message.subject }, phone: { subject: begin + message.subject, body: message.intro } };
  if (about.held || about.counted) {
    const n = row.events.toLocaleString("en-US"), one = row.events === 1;
    const words: Words = about.held ? { subject: `${n} ${one ? "alert was" : "alerts were"} held back`, body: row.rule ? `More came from "${row.rule}" in an hour than anybody can read, so this is one message for the rest of them.` : `${about.mails ? "Your workspace has sent as many mails" : `${site.name} has sent as many messages`} as fit into a day, so this is one message for the rest of them.` }
      : { subject: `${about.event}: ${one ? "once" : `${n} times`} in the last hour`, body: "" };
    return { note: { subject: words.subject, intro: words.body, lines: [], ...(whose && (about.counted || row.rule) ? { footer: whose } : {}), ...link(about.held ? "See all of them" : undefined) }, phone: words };
  }
  const values: Values = { ...about, site: site.name, link: url || null }, ours = about.words ?? { subject: "{{event}}", body: "{{account}}, {{plan}}, {{amount}}." }, more = row.events - 1, rest = more > 0 ? `, and ${more.toLocaleString("en-US")} more` : "";
  // Words of ours that are ready can name something that looks like a field, so nothing is filled in there.
  const subject = went?.subject ?? begin + (row.subject ? fillLine(row.subject, values) : ours.ready ? ours.subject : fillLine(ours.subject, values)) + rest;
  const body = went ? went.body : row.body ? fill(row.body, values) : ours.ready ? [{ text: ours.body, filled: true as const }] : fill(ours.body, values), quiet = forPhone(ours);
  const lines = [...(about.lines ?? []), ...(more > 0 ? [{ text: `${more.toLocaleString("en-US")} more came within the minute`, ...(about.all && base ? { url: base + about.all } : {}) }] : [])];
  // Whoever gets it once more reads there when it happened, unless the words say so already.
  const again = late === "again" && !/\{\{\s*time\s*\}\}/.test(row.body ?? ours.body), past = about.time && (late === "first" || again) ? `It happened on ${about.time}${again ? "" : ", and could not be sent before"}.` : "";
  const footer = [about.footer, past, whose, credit].filter(Boolean).join("\n"), onPhone = row.body ? fillLine(row.body, values, true) : ours.ready ? ours.body : fillLine(quiet.body, values, true);
  return {
    note: { subject, intro: "", body, lines, ...(footer ? { footer } : {}), ...link() }, went: { subject, body },
    // A phone lies on the table: without the account, and without what your own properties say.
    phone: { subject: begin + (row.subject ? fillLine(row.subject, values, true) : ours.ready ? ours.subject : fillLine(quiet.subject, values, true)) + rest, body: [onPhone, whose].filter(Boolean).join("\n") },
  };
}
/** Whoever shows a region or a city has to say where it is from. */
const PLACE = /\{\{\s*(?:region|city)\s*\}\}/;
export const creditFor = async (subject: string | null, body: string | null, about: Said | null): Promise<string | undefined> => ((about?.region || about?.city) && PLACE.test(`${subject ?? ""} ${body ?? ""}`) ? (await placesCredit()).map(({ text }) => text).join(" ") || undefined : undefined);

async function sendOne(site: Site, row: Row, how: How): Promise<{ sent: Delivered; went?: Went }> {
  const [place, whom] = row.place.split(":"), { note, phone, went } = lay(site, row, { ...how, credit: await creditFor(row.subject, row.body, row.about), late: Date.now() - row.at.getTime() > LATE ? (row.arrived ? "again" : "first") : undefined }), path = row.about?.path ?? `/${site.id}`;
  // The same message tried twice stands there once, because it has the same tag.
  if (place === "phone") { const said = row.about?.went ?? { subject: phone.subject, body: [{ text: phone.body }] }; return { sent: await tellPhones(site, whom, { title: said.subject, body: asJson(said.body), path, tag: `${site.id} ${row.key}` }, { urgency: "high" }), went: went && said }; }
  if (place === "hook") { const { facts, type = `alert.${row.kind}` } = row.about ?? {}; return { sent: await sendToHook(site.id, whom, note, { id: `msg_${row.id}`, type, at: row.at, about: { ...(facts ?? (row.about?.message ? {} : row.about)), ...(row.events > 1 ? { count: row.events } : {}) } }, row.attempts - 1), went }; }
  return { sent: place === "slack" ? await toSlack(site, note) : await byMail(site, whom, note, row.kind, how.asked), went };
}
export interface Tried { name: string; ok: boolean; /** Why it did not arrive. */ why?: string }
/** Sends something once and right now, for whoever wants to see it at its places. Nothing of it is written down, and it is not tried again. `real`: it is no example, so nothing in front of it says that it is a test. */
export async function sendOnce(site: Site, places: Way[], row: Pick<Row, "rule" | "kind" | "about" | "subject" | "body">, { real }: { real?: boolean } = {}): Promise<Tried[]> {
  const id = `test_${randomBytes(12).toString("hex")}`, named = await hasOthers(site), about = row.about && { ...row.about, facts: { ...row.about.facts, test: true } };
  return Promise.all(places.map(async ({ place, name }) => {
    const { sent } = await sendOne(site, { ...row, about, id, rule_id: null, key: id, place, at: new Date(), arrived: false, attempts: 1, events: 1 }, { named, test: !real, asked: true });
    if (sent.off) await raiseOff(site, sent.off);
    return sent.state === "sent" ? { name, ok: true } : { name, ok: false, why: sent.why };
  }));
}
async function toSlack(site: Site, note: Note): Promise<Delivered> {
  if (isOpenDemo(site.id)) return { state: "sent" };
  if (!site.slack_webhook_enc) return { state: "refused", why: "Slack was taken off the list." };
  if (hosted() && !limits.hooks.allow(site.workspace_id)) return { state: "later", why: "This workspace sent as many messages as a day has room for.", wait: 3_600_000 };
  return sendBefore(site.slack_webhook_enc, note);
}
/** An answer below 500 turns an address away for now. Many mail servers do that to whoever writes to somebody for the first time, and take it a few minutes later. */
const later = (error: unknown) => !!(error as { rejectedErrors?: { responseCode?: number }[] } | null)?.rejectedErrors?.some(({ responseCode }) => responseCode && responseCode < 500);
async function byMail(site: Site, whom: string, note: Note, about: string, asked?: boolean): Promise<Delivered> {
  // An address without a member is one that whoever runs their own install wrote down. With many customers there are none.
  const kind: StopKind = about === "weekly" || about === "monthly" ? about : "alerts", other = whom.startsWith("~");
  const person = other ? addressBehind(site, whom) : (await one<{ email: string }>("select m.email from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id where m.id::text = $1 and p.workspace_id = $2 and (p.only_sites is null or $3 = any (p.only_sites))", [whom, site.workspace_id, site.id]))?.email;
  if (!person) return { state: "refused", why: other ? "This address was taken off the list." : "This person may not see the site any more." };
  const [address] = await stillWant(site.id, kind, [person]);
  if (!address) return { state: "refused", why: `${person} stopped ${STOPPABLE[kind]}.` };
  if (hosted() && mailReady() && !(kind === "alerts" ? limits.alertMail : limits.summaryMail).allow(site.workspace_id)) return { state: "later", why: "This workspace has sent as many messages by mail as it can in a day.", wait: 3_600_000 };
  const why = `You get this because your address is on the list for messages about ${plain(site.name)}. You can stop these mails in your account (${publicUrl()}/account).`;
  return mailOnce(address, { ...note, why, stop: stopLink(site.id, kind, address) }, asked);
}
/** A mail server that said nothing for ten seconds. For a minute no other mail waits for it, or what goes to the chats of other sites would come late as well. */
let silent: { server?: string; until: number; sent: Delivered } | undefined;
/** One mail to one address, once, and how it went. `asked`: somebody pressed a button for it, so it is really tried. */
export async function mailOnce(address: string, mail: Mail, asked?: boolean): Promise<Delivered> {
  if (!mailReady()) return hosted() ? { state: "later", why: "Mail cannot be sent right now.", wait: 60_000 } : { state: "refused", why: "Email needs SMTP_URL and MAIL_FROM on the server." };
  const server = process.env.SMTP_URL;
  if (!asked && silent && silent.server === server && Date.now() < silent.until) return silent.sent;
  try { await sendMail(address, mail); silent = undefined; return { state: "sent" }; }
  catch (error) {
    if (hosted()) await mailFailed(error);
    // On an install of one's own whoever reads this is the one who can do something about the server.
    const said = hosted() ? "The mail could not be sent." : `Email: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
    if (refused(error) && !later(error)) return { state: "refused", why: hosted() ? `The mail server takes nothing for ${address}.` : said };
    const sent: Delivered = { state: "later", why: said, wait: 60_000 };
    if ((error as { code?: string } | null)?.code === "ETIMEDOUT") silent = { server, until: Date.now() + 60_000, sent };
    return sent;
  }
}
