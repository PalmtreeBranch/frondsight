import { mailFailed, orWrite, plain, refused } from "../accounts/mails.ts";
import { isUuid, sql, type Queryable } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { decrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { limits } from "../ingest/ratelimit.ts";
import { mailReady, sendMail, type Message } from "../mail.ts";
import { furtherPlaces, sendLater, type About } from "./further.ts";
import { stillWant, stopLink, type StopKind } from "./stops.ts";

/** Only Slack's own webhook host is accepted, so this setting cannot be used to make the server call other addresses. */
export function validSlackWebhook(url: string): boolean {
  try { const parsed = new URL(url); return parsed.protocol === "https:" && parsed.host === "hooks.slack.com" && parsed.pathname.length > 10; } catch { return false; }
}

const slackText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderSlack(message: Message) {
  const lines = message.lines.map(line => `• ${line.url ? `<${line.url}|${slackText(line.text)}>` : slackText(line.text)}`);
  const text = [`*${slackText(message.subject)}*`, slackText(message.intro), ...(lines.length ? ["", ...lines] : []), ...(message.footer ? ["", slackText(message.footer)] : []), ...(message.link ? [`<${message.link.url}|${slackText(message.link.label)}>`] : [])].join("\n");
  return { text: text.slice(0, 35_000), unfurl_links: false };
}

export interface Reader { id: string; email: string; /** Gets the alerts and weekly summaries of the site by mail. */ on: boolean }
/** The people of the workspace of a site, for a form to tick. With many customers nobody else can be on the list, or a site could write to strangers in our name. */
export const readers = (site: Pick<Site, "workspace_id" | "alert_emails">) => sql<Reader>('select m.id, m.email, m.email = any($2::text[]) as "on" from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at, m.email', [site.workspace_id, site.alert_emails]);
/**
 * The addresses behind the ticks, for the transaction that stores them with the site. Whoever is not in the workspace is left
 * out. It holds the workspace, as leaving does, so nobody who goes at this very moment stays on the list.
 */
export async function chosenReaders(db: Queryable, workspaceId: string, ids: unknown[]): Promise<string[]> {
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [workspaceId]);
  const chosen = await db.query("select m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = any($2::uuid[]) order by p.created_at, m.email", [workspaceId, ids.filter(isUuid)]);
  return chosen.rows.map(row => row.email);
}

/**
 * To each person alone: the link that stops these mails is for one address, and whoever only reads is not told who else is on
 * the list. It counts as sent when one of them got it. After a server that does not answer it stops, so nobody waits for the rest.
 */
async function mailPeople(site: Site, to: string[], message: Message, kind: StopKind): Promise<void> {
  if (hosted() && !limits.alertMail.allow(site.workspace_id, to.length)) throw new Error("This workspace has sent as many messages by mail as it can in a day");
  const why = `You get this because your address is on the list for messages about ${plain(site.name)}. You can take it off in your account (${publicUrl()}/account).`;
  let taken = 0, down = false, last: unknown;
  for (let next = 0; next < to.length && !down; next += 5) await Promise.all(to.slice(next, next + 5).map(async address => {
    try { await sendMail(address, { ...message, why, stop: stopLink(site.id, kind, address) }); taken++; } catch (error) { last = error; down ||= !refused(error); if (hosted()) await mailFailed(error); }
  }));
  if (!taken) throw hosted() ? new Error("The mail could not be sent") : last;
}

/** Sends to every channel that is set up. It throws when nothing got through, and the caller tries again later. Nothing is sent, and nothing is wrong, when everybody has stopped this kind of mail. */
export async function notify(site: Site, message: Message, kind: StopKind = "alerts", about: Partial<About> = {}): Promise<{ sent: string[] }> {
  // Somebody can have left since the list was saved. Asked before anything goes out, so an error here sends nothing twice.
  const chosen = hosted() && site.alert_emails.length ? (await readers(site)).filter(reader => reader.on).map(reader => reader.email) : site.alert_emails, to = await stillWant(site.id, kind, chosen);
  // They come first: when they cannot be put down, nothing went out yet. A summary of the week is nothing to wake a phone for.
  const places = await furtherPlaces(site.id, kind === "alerts" ? to : []), webhook = decrypt(site.slack_webhook_enc), sent = places.map(({ name }) => name), failed: string[] = [];
  if (places.length) await sendLater(site.id, kind, places, message, { type: "message", path: `/${encodeURIComponent(site.id)}`, ...about });
  if (webhook) {
    try {
      const response = await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(renderSlack(message)), redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Slack answered ${response.status}`);
      sent.push("Slack");
    } catch (error) { failed.push(error instanceof Error ? error.message : "Slack failed"); }
  }
  if (to.length && mailReady()) {
    try { await mailPeople(site, to, message, kind); sent.push("email"); }
    catch (error) { const why = error instanceof Error ? error.message : "failed"; failed.push(hosted() ? why : `Email: ${why}`); }
  }
  if (!sent.length && !failed.length && chosen.length && !to.length) return { sent };
  if (!sent.length) throw new Error(failed.length ? failed.join("; ") : nowhere(site, to));
  return { sent };
}

/** Why a message has nowhere to go. A customer can do nothing about the server, so they read something else than whoever runs it. */
export function nowhere(site: Site, to = site.alert_emails): string {
  if (hosted()) {
    if (site.slack_webhook_enc && !decrypt(site.slack_webhook_enc)) return "The saved Slack webhook cannot be read any more. Paste it again.";
    if (to.length) return `Mail cannot be sent right now. ${orWrite("Try again later")}`;
    return site.alert_emails.length ? "Nobody who was chosen for these messages is in this workspace any more. Choose somebody else in the settings of the site." : "No Slack webhook is set up, and nobody is chosen to get these messages by mail.";
  }
  if (site.slack_webhook_enc && !decrypt(site.slack_webhook_enc)) return "The saved Slack webhook cannot be read any more, because APP_SECRET is not the one it was saved with. Paste the webhook again.";
  if (site.alert_emails.length) return "Email needs SMTP_URL and MAIL_FROM on the server.";
  return "No Slack webhook or email address is set up.";
}
export const canNotify = (site: Site) => Boolean(decrypt(site.slack_webhook_enc) || (site.alert_emails.length && mailReady()));
/** The same with the chats, programs and push devices whose address stands in the settings. */
export async function canReach(site: Site): Promise<boolean> {
  if (canNotify(site)) return true;
  const chosen = hosted() && site.alert_emails.length ? (await readers(site)).filter(reader => reader.on).map(reader => reader.email) : site.alert_emails;
  return (await furtherPlaces(site.id, chosen)).length > 0;
}
