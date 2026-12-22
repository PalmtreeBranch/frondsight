import nodemailer from "nodemailer";
import { decrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";

export const publicUrl = () => (process.env.PUBLIC_URL || "").replace(/\/$/, "");
export const emailReady = () => Boolean(process.env.SMTP_URL && process.env.MAIL_FROM);

/** Only Slack's own webhook host is accepted, so this setting cannot be used to make the server call other addresses. */
export function validSlackWebhook(url: string): boolean {
  try { const parsed = new URL(url); return parsed.protocol === "https:" && parsed.host === "hooks.slack.com" && parsed.pathname.length > 10; } catch { return false; }
}

export interface Message { subject: string; intro: string; lines: { text: string; url?: string }[]; footer?: string; link?: { label: string; url: string } }

const slackText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const html = (text: string) => slackText(text).replace(/"/g, "&quot;");

export function renderSlack(message: Message) {
  const lines = message.lines.map(line => `• ${line.url ? `<${line.url}|${slackText(line.text)}>` : slackText(line.text)}`);
  const text = [`*${slackText(message.subject)}*`, slackText(message.intro), ...(lines.length ? ["", ...lines] : []), ...(message.footer ? ["", slackText(message.footer)] : []), ...(message.link ? [`<${message.link.url}|${slackText(message.link.label)}>`] : [])].join("\n");
  return { text: text.slice(0, 35_000), unfurl_links: false };
}

export function renderEmail(message: Message) {
  const text = [message.intro, "", ...message.lines.map(line => `- ${line.text}${line.url ? ` (${line.url})` : ""}`), ...(message.footer ? ["", message.footer] : []), ...(message.link ? ["", `${message.link.label}: ${message.link.url}`] : [])].join("\n");
  const body = `<div style="font-family:Inter,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px">
<p style="font-size:18px;font-weight:500;margin:0 0 8px">${html(message.subject)}</p><p style="margin:0 0 16px;color:#555">${html(message.intro)}</p>
${message.lines.length ? `<ul style="padding-left:18px;margin:0 0 16px">${message.lines.map(line => `<li style="margin:0 0 6px">${line.url ? `<a href="${html(line.url)}" style="color:#1a1a1a">${html(line.text)}</a>` : html(line.text)}</li>`).join("")}</ul>` : ""}
${message.footer ? `<p style="margin:0 0 16px;color:#555">${html(message.footer)}</p>` : ""}${message.link ? `<p style="margin:0"><a href="${html(message.link.url)}" style="color:#1a1a1a">${html(message.link.label)}</a></p>` : ""}</div>`;
  return { subject: message.subject, text, html: body };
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
  if (site.alert_emails.length && emailReady()) {
    try {
      // The library waits minutes for a mail server that does not answer. The other work of the round should not.
      const transport = nodemailer.createTransport({ url: process.env.SMTP_URL, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
      await transport.sendMail({ from: process.env.MAIL_FROM, to: site.alert_emails, ...renderEmail(message) });
      sent.push("email");
    } catch (error) { failed.push(`Email: ${error instanceof Error ? error.message : "failed"}`); }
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
export const canNotify = (site: Site) => Boolean(decrypt(site.slack_webhook_enc) || (site.alert_emails.length && emailReady()));
