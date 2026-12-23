import { mailFailed, plain, refused } from "../accounts/mails.ts";
import { one, sql } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { decrypt } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { sendToHook, type Delivered } from "../hooks/hooks.ts";
import { nextTry } from "../hooks/outcome.ts";
import { sendChat } from "../hooks/send.ts";
import type { Note } from "../hooks/shapes.ts";
import { limits } from "../ingest/ratelimit.ts";
import { mailReady, sendMail } from "../mail.ts";
import { placesCredit } from "../places/credit.ts";
import { tellPhones } from "../push/devices.ts";
import { standing } from "../workspace/standing.ts";
import { asJson, fill, fillLine, type Values } from "./fill.ts";
import { STOPPABLE, stillWant, stopLink, type StopKind } from "./stops.ts";
import { addressBehind } from "./where.ts";
import { forPhone, LATE, type Said, type Went, type Words } from "./words.ts";

/** One message to one place. `subject` and `body` are the customer's own words, as they stand in the rule now. */
interface Row { id: string; rule_id: string | null; rule: string | null; kind: string; key: string; place: string; at: Date; attempts: number; events: number; about: Said | null; subject: string | null; body: string | null }
type Tell = (site: Site, key: string, what: { subject: string; lines: string[]; go: string }) => Promise<unknown>;

/** Messages that come by themselves can wait a little when something has just happened somewhere. */
const SUMMARIES = ["weekly", "monthly", "morning"];
/** Whatever is due, for six sites at once and the longest waiting first. Says whether something is left when `signal` ends it. */
export async function sendDue(tellAdmins: Tell, signal?: AbortSignal): Promise<boolean> {
  // After a long stop or a restored backup, nobody wants to hear what was new days ago.
  await sql("update frondsight.sent set try_at = null, last_error = coalesce(last_error, 'It could not be sent within two days, so it was left out.') where try_at <= now() and at < now() - interval '2 days'");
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
export const dropRule = (siteId: string, ruleId: string, why: string) => sql("update frondsight.sent set try_at = null, last_error = $3 where site_id = $1 and rule_id = $2 and try_at is not null", [siteId, ruleId, why]);

const TURN = 12;
/** Whoever takes a row holds it for ten minutes, so no second process sends it as well. Twelve at twenty seconds each take four. Says whether there can be more. */
async function sendFor(site: Site, tellAdmins: Tell): Promise<boolean> {
  const rows = await sql<Row>(`update frondsight.sent s set attempts = s.attempts + 1, try_at = now() + interval '10 minutes' from
      (select x.id, r.subject, r.body from frondsight.sent x left join frondsight.alert_rules r on r.id = x.rule_id where x.site_id = $1 and x.try_at <= now() order by x.kind = any($2), x.try_at, x.id limit ${TURN} for update of x skip locked) due
    where s.id = due.id returning s.id, s.rule_id, s.rule, s.kind, s.key, s.place, s.at, s.attempts, s.events, s.about, due.subject, due.body`, [site.id, SUMMARIES]);
  const places = Map.groupBy(rows.sort((a, b) => Number(a.id) - Number(b.id)), row => row.place);
  // The places at the same time, and what goes to one of them one after the other.
  await Promise.all([...places.values()].map(async all => { for (const row of all) {
    const { sent, went } = await sendOne(site, row), next = nextTry(sent, row.attempts);
    // The words as they went out stay for whoever wants to read them later, and a second try says the same as the first.
    await sql("update frondsight.sent set delivered_at = case when $2 then now() end, try_at = $3, last_error = $4, about = case when $5::jsonb is null or about is null then about else about || jsonb_build_object('went', $5::jsonb) end where id = $1", [row.id, sent.state === "sent", next, sent.state === "sent" ? null : sent.why, went ? JSON.stringify(went) : null]);
    if (sent.off) await tellAdmins(site, sent.off.key, { subject: sent.off.subject, lines: sent.off.lines, go: `/${site.id}/settings` });
  } }));
  return rows.length === TURN;
}

/** A message for every place but a phone, one for a phone, and the words in it that somebody can read later. */
interface Laid { note: Note; phone: Words; went?: Went }
export function lay(site: Site, row: Pick<Row, "rule" | "kind" | "events" | "about" | "subject" | "body">, credit?: string, late = false): Laid {
  // An install that does not know its own address sends no links.
  const about = row.about ?? {} as Said, { went, message } = about, base = publicUrl(), url = base && base + (about.path ?? `/${site.id}`), link = (label = "Open it in FrondSight") => (url ? { link: { label, url } } : {});
  if (message) return { note: message, phone: { subject: message.subject, body: message.intro } };
  if (about.held || about.counted) {
    const n = row.events.toLocaleString("en-US"), one = row.events === 1;
    const words: Words = about.held ? { subject: `${n} ${one ? "alert was" : "alerts were"} held back`, body: row.rule ? `More came from "${row.rule}" in an hour than anybody can read, so this is one message for the rest of them.` : `${site.name} has sent as many messages as fit into a day, so this is one message for the rest of them.` }
      : { subject: `${about.event}: ${one ? "once" : `${n} times`} in the last hour`, body: "" };
    return { note: { subject: words.subject, intro: words.body, lines: [], ...link(about.held ? "See all of them" : undefined) }, phone: words };
  }
  const values: Values = { ...about, site: site.name, link: url || null }, ours = about.words ?? { subject: "{{event}}", body: "{{account}}, {{plan}}, {{amount}}." }, more = row.events - 1, rest = more > 0 ? `, and ${more.toLocaleString("en-US")} more` : "";
  // Words of ours that are ready can name something that looks like a field, so nothing is filled in there.
  const subject = went?.subject ?? (row.subject ? fillLine(row.subject, values) : ours.ready ? ours.subject : fillLine(ours.subject, values)) + rest;
  const body = went ? went.body : row.body ? fill(row.body, values) : ours.ready ? [{ text: ours.body, filled: true as const }] : fill(ours.body, values), quiet = forPhone(ours);
  const lines = [...(about.lines ?? []), ...(more > 0 ? [{ text: `${more.toLocaleString("en-US")} more came within the minute`, ...(about.all && base ? { url: base + about.all } : {}) }] : [])];
  const footer = [about.footer, late && about.time ? `It happened on ${about.time}, and could not be sent before.` : "", credit].filter(Boolean).join("\n");
  return {
    note: { subject, intro: "", body, lines, ...(footer ? { footer } : {}), ...link() }, went: { subject, body },
    // A phone lies on the table: without the account, and without what your own properties say.
    phone: { subject: (row.subject ? fillLine(row.subject, values, true) : ours.ready ? ours.subject : fillLine(quiet.subject, values, true)) + rest, body: row.body ? fillLine(row.body, values, true) : ours.ready ? ours.body : fillLine(quiet.body, values, true) },
  };
}
/** Whoever shows a region or a city has to say where it is from. */
const PLACE = /\{\{\s*(?:region|city)\s*\}\}/;
export const creditFor = async (subject: string | null, body: string | null, about: Said | null): Promise<string | undefined> => ((about?.region || about?.city) && PLACE.test(`${subject ?? ""} ${body ?? ""}`) ? (await placesCredit()).map(({ text }) => text).join(" ") || undefined : undefined);

async function sendOne(site: Site, row: Row): Promise<{ sent: Delivered; went?: Went }> {
  const [place, whom] = row.place.split(":"), { note, phone, went } = lay(site, row, await creditFor(row.subject, row.body, row.about), Date.now() - row.at.getTime() > LATE), path = row.about?.path ?? `/${site.id}`;
  // The same message tried twice stands there once, because it has the same tag.
  if (place === "phone") { const said = row.about?.went ?? { subject: phone.subject, body: [{ text: phone.body }] }; return { sent: await tellPhones(site, whom, { title: said.subject, body: asJson(said.body), path, tag: `${site.id} ${row.key}` }, { urgency: "high" }), went: went && said }; }
  if (place === "hook") { const { facts, type = `alert.${row.kind}` } = row.about ?? {}; return { sent: await sendToHook(site.id, whom, note, { id: `msg_${row.id}`, type, at: row.at, about: { ...(facts ?? (row.about?.message ? {} : row.about)), ...(row.events > 1 ? { count: row.events } : {}) } }, row.attempts - 1), went }; }
  return { sent: place === "slack" ? await toSlack(site, note) : await byMail(site, whom, note, row.kind), went };
}
async function toSlack(site: Site, note: Note): Promise<Delivered> {
  const webhook = decrypt(site.slack_webhook_enc);
  if (!webhook) return { state: "refused", why: site.slack_webhook_enc ? "The saved Slack webhook cannot be read any more. Paste it again." : "Slack was taken off the list." };
  if (hosted() && !limits.hooks.allow(site.workspace_id)) return { state: "later", why: "This workspace sent as many messages as a day has room for.", wait: 3_600_000 };
  return sendChat(webhook, note);
}
async function byMail(site: Site, whom: string, note: Note, about: string): Promise<Delivered> {
  // An address without a member is one that whoever runs their own install wrote down. With many customers there are none.
  const kind: StopKind = about === "weekly" || about === "monthly" ? about : "alerts", other = whom.startsWith("~");
  const person = other ? addressBehind(site, whom) : (await one<{ email: string }>("select m.email from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id where m.id::text = $1 and p.workspace_id = $2 and (p.only_sites is null or $3 = any (p.only_sites))", [whom, site.workspace_id, site.id]))?.email;
  if (!person) return { state: "refused", why: other ? "This address was taken off the list." : "This person may not see the site any more." };
  const [address] = await stillWant(site.id, kind, [person]);
  if (!address) return { state: "refused", why: `${person} stopped ${STOPPABLE[kind]}.` };
  if (!mailReady()) return hosted() ? { state: "later", why: "Mail cannot be sent right now.", wait: 60_000 } : { state: "refused", why: "Email needs SMTP_URL and MAIL_FROM on the server." };
  if (hosted() && !limits.alertMail.allow(site.workspace_id)) return { state: "later", why: "This workspace has sent as many messages by mail as it can in a day.", wait: 3_600_000 };
  const why = `You get this because your address is on the list for messages about ${plain(site.name)}. You can take it off in your account (${publicUrl()}/account).`;
  try { await sendMail(address, { ...note, why, stop: stopLink(site.id, kind, address) }); return { state: "sent" }; }
  catch (error) {
    if (hosted()) await mailFailed(error);
    // On an install of one's own whoever reads this is the one who can do something about the server.
    const said = hosted() ? "The mail could not be sent." : `Email: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
    return refused(error) ? { state: "refused", why: hosted() ? `The mail server takes nothing for ${address}.` : said } : { state: "later", why: said, wait: 60_000 };
  }
}
