import nodemailer from "nodemailer";
import { hosted, publicUrl } from "./core/env.ts";
import { operator, supportEmail } from "./operator.ts";

export const mailReady = () => Boolean(process.env.SMTP_URL && process.env.MAIL_FROM);

export interface Message { subject: string; intro: string; lines: { text: string; url?: string }[]; footer?: string; link?: { label: string; url: string } }
/** `why` says why this person gets the message. On a hosted install every mail ends with it. */
export interface Mail extends Message { why?: string }

const html = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Why somebody gets this, who sends it, and what is done with their address. A self-hosted install writes to its own team, so it leaves this out. */
function ending(why?: string): { text: string[]; html: string } {
  if (!hosted()) return { text: [], html: "" };
  const who = operator(), about = [why, who && `${who.name}, ${who.address}`].filter(Boolean).join(" "), privacy = `${publicUrl()}/privacy`;
  return { text: ["", "--", about, `Privacy: ${privacy}`], html: `<p style="margin:24px 0 0;font-size:13px;color:#777">${html(about)} <a href="${html(privacy)}" style="color:#777">Privacy</a></p>` };
}

export function renderEmail(message: Mail) {
  const end = ending(message.why);
  const text = [message.intro, "", ...message.lines.map(line => `- ${line.text}${line.url ? ` (${line.url})` : ""}`), ...(message.footer ? ["", message.footer] : []), ...(message.link ? ["", `${message.link.label}: ${message.link.url}`] : []), ...end.text].join("\n");
  const body = `<div style="font-family:Inter,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px">
<p style="font-size:18px;font-weight:500;margin:0 0 8px">${html(message.subject)}</p><p style="margin:0 0 16px;color:#555">${html(message.intro).replace(/\n/g, "<br>")}</p>
${message.lines.length ? `<ul style="padding-left:18px;margin:0 0 16px">${message.lines.map(line => `<li style="margin:0 0 6px">${line.url ? `<a href="${html(line.url)}" style="color:#1a1a1a">${html(line.text)}</a>` : html(line.text)}</li>`).join("")}</ul>` : ""}
${message.footer ? `<p style="margin:0 0 16px;color:#555">${html(message.footer)}</p>` : ""}${message.link ? `<p style="margin:0"><a href="${html(message.link.url)}" style="color:#1a1a1a">${html(message.link.label)}</a></p>` : ""}${end.html}</div>`;
  return { subject: message.subject, text, html: body };
}

/** The library waits minutes for a mail server that does not answer. The other work of the round should not. */
const transport = () => nodemailer.createTransport({ url: process.env.SMTP_URL, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });

/** Sends one message, to several people as one mail that names them all. Throws when the mail server takes it for nobody. */
export async function sendMail(to: string | string[], message: Mail): Promise<void> {
  if (!mailReady()) throw new Error("Email needs SMTP_URL and MAIL_FROM on the server.");
  // As an object an address stays one address, whatever is in it. As text, the library would look for names and lists.
  await transport().sendMail({ from: process.env.MAIL_FROM, replyTo: supportEmail(), to: [to].flat().map(address => ({ name: "", address })), ...renderEmail(message) });
}

/** Asks the mail server whether it would take a message from us. Gives back what is wrong, or nothing. */
export const mailProblem = (): Promise<string | undefined> => transport().verify().then(() => undefined, error => (error instanceof Error ? error.message : String(error)));
