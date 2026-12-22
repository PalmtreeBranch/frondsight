import { decrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { mailReady, sendMail, type Message } from "../mail.ts";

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

/** Sends to every channel that is set up. It throws when nothing got through, and the caller tries again later. */
export async function notify(site: Site, message: Message): Promise<{ sent: string[] }> {
  const webhook = decrypt(site.slack_webhook_enc), sent: string[] = [], failed: string[] = [];
  if (webhook) {
    try {
      const response = await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(renderSlack(message)), redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Slack answered ${response.status}`);
      sent.push("Slack");
    } catch (error) { failed.push(error instanceof Error ? error.message : "Slack failed"); }
  }
  if (site.alert_emails.length && mailReady()) {
    try { await sendMail(site.alert_emails, { ...message, why: `You get this because your address is on the list for messages about ${site.name}.` }); sent.push("email"); }
    catch (error) { failed.push(`Email: ${error instanceof Error ? error.message : "failed"}`); }
  }
  if (!sent.length) throw new Error(failed.length ? failed.join("; ") : nowhere(site));
  return { sent };
}

/** Why a message has nowhere to go. */
export function nowhere(site: Site): string {
  if (site.slack_webhook_enc && !decrypt(site.slack_webhook_enc)) return "The saved Slack webhook cannot be read any more, because APP_SECRET is not the one it was saved with. Paste the webhook again.";
  if (site.alert_emails.length) return "Email needs SMTP_URL and MAIL_FROM on the server.";
  return "No Slack webhook or email address is set up.";
}
export const canNotify = (site: Site) => Boolean(decrypt(site.slack_webhook_enc) || (site.alert_emails.length && mailReady()));
