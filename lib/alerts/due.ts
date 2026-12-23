import { sql } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { decrypt } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { sendToHook, type Delivered } from "../hooks/hooks.ts";
import { nextTry } from "../hooks/outcome.ts";
import { sendChat } from "../hooks/send.ts";
import type { Note } from "../hooks/shapes.ts";
import { sendMail, type Message } from "../mail.ts";
import { tellPhones } from "../push/devices.ts";
import { standing } from "../workspace/standing.ts";
import { fill, fillLine, type Values } from "./fill.ts";
import type { About } from "./further.ts";
import { stillWant, stopLink } from "./stops.ts";

/** `about` holds what is known by the names of `FIELDS`, and `path`, the page behind the message. Where the words are there already, as `message`, they are taken as they are. */
interface Row { id: string; kind: string; key: string; place: string; at: Date; attempts: number; about: Values & { path?: string } & ({ message?: undefined } | About & { message: Message }); subject: string | null; body: string | null }
type Tell = (site: Site, key: string, what: { subject: string; lines: string[]; go: string }) => Promise<unknown>;

/** Whatever is due, for six sites at once and the longest waiting first. Says whether something is left when `signal` ends it. */
export async function sendDue(tellAdmins: Tell, signal?: AbortSignal): Promise<boolean> {
  const ids = (await sql("select site_id from frondsight.sent where try_at <= now() group by site_id order by min(try_at) limit 300")).map(row => row.site_id as string);
  const all = Promise.all(Array.from({ length: 6 }, async () => { for (let id; !signal?.aborted && (id = ids.shift());) { const site = await siteById(id); await (site && (await standing(site.workspace_id)).reports ? sendFor(site, tellAdmins) : drop(id)); } }));
  // Whoever answers slowly ends by itself and notes how it went. Nobody else waits for that.
  await (signal ? Promise.race([all, new Promise<void>(end => { signal.addEventListener("abort", () => end(), { once: true }); })]) : all);
  if (signal?.aborted) all.catch(error => console.error("[frondsight] messages were not sent:", (error as Error).message));
  return ids.length > 0 || Boolean(signal?.aborted);
}
/** A message about a site that is closed or locked would lead to pages that nobody can open. */
const drop = (siteId: string) => sql("update frondsight.sent set try_at = null, last_error = 'The site was closed or locked.', about = case when about ? 'message' then null else about end where site_id = $1 and try_at is not null", [siteId]);
/** Whoever takes a row holds it for ten minutes, so no second process sends it as well. Twelve at twenty seconds each take four. */
async function sendFor(site: Site, tellAdmins: Tell): Promise<void> {
  const rows = await sql<Row>(`update frondsight.sent s set attempts = s.attempts + 1, try_at = now() + interval '10 minutes' from
      (select x.id, r.subject, r.body from frondsight.sent x left join frondsight.alert_rules r on r.id = x.rule_id where x.site_id = $1 and x.try_at <= now() order by x.try_at, x.id limit 12 for update of x skip locked) due
    where s.id = due.id returning s.id, s.kind, s.key, s.place, s.at, s.attempts, s.about, due.subject, due.body`, [site.id]);
  const places = Map.groupBy(rows.sort((a, b) => Number(a.id) - Number(b.id)), row => row.place);
  // The places at the same time, and what goes to one of them one after the other.
  await Promise.all([...places.values()].map(async all => { for (const row of all) {
    const sent = await sendOne(site, row), next = nextTry(sent, row.attempts);
    // Words that name accounts go as soon as nobody needs them any more.
    await sql("update frondsight.sent set delivered_at = case when $2 then now() end, try_at = $3, last_error = $4, about = case when $5 then null else about end where id = $1", [row.id, sent.state === "sent", next, sent.state === "sent" ? null : sent.why, !next && !!row.about.message]);
    if (sent.off) await tellAdmins(site, sent.off.key, { subject: sent.off.subject, lines: sent.off.lines, go: `/${site.id}/settings` });
  } }));
}
function sendOne(site: Site, row: Row): Promise<Delivered> {
  const [place, whom] = row.place.split(":");
  if (row.about.message) {
    const { message, type, facts, path } = row.about;
    // The names of the accounts stand in the lines, and a phone shows none of them.
    return place === "phone" ? tellPhones(site, whom, { title: message.subject, body: message.intro, path, tag: `${site.id} ${row.key}` }, { urgency: "high" }) : sendToHook(site.id, whom, message, { id: `msg_${row.id}`, type, at: row.at, about: facts }, row.attempts - 1);
  }
  const path = row.about.path ?? `/${site.id}`, values: Values = { ...row.about, site: site.name, link: publicUrl() + path };
  const subject = row.subject || "{{event}}", body = row.body || "{{account}}, {{plan}}, {{amount}}.";
  const note: Note = { subject: fillLine(subject, values), intro: "", body: fill(body, values), lines: [], link: { label: "Open it in FrondSight", url: publicUrl() + path } };
  // A phone lies on the table: without the account. The same message tried twice stands there once, because it has the same tag.
  if (place === "phone") return tellPhones(site, whom, { title: fillLine(subject, values, true), body: fillLine(body, values, true), path, tag: `${site.id} ${row.key}` }, { urgency: "high" });
  if (place === "hook") return sendToHook(site.id, whom, note, { id: `msg_${row.id}`, type: `alert.${row.kind}`, at: row.at, about: row.about }, row.attempts - 1);
  if (place === "slack") return sendChat(decrypt(site.slack_webhook_enc) ?? "", note);
  return byMail(site, whom, note);
}
async function byMail(site: Site, memberId: string, note: Note): Promise<Delivered> {
  const [person] = await sql("select m.email from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id where m.id::text = $1 and p.workspace_id = $2 and (p.only_sites is null or $3 = any (p.only_sites))", [memberId, site.workspace_id, site.id]);
  const [address] = person ? await stillWant(site.id, "alerts", [person.email]) : [];
  if (!address) return { state: "refused", why: "This person has stopped these mails, or may not see the site any more." };
  try { await sendMail(address, { ...note, stop: stopLink(site.id, "alerts", address) }); return { state: "sent" }; } catch { return { state: "later", why: "The mail could not be sent.", wait: 60_000 }; }
}
