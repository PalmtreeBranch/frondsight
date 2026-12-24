import nodemailer from "nodemailer";
import { asHtml, asText, type Part } from "./alerts/fill.ts";
import { stopHeaders } from "./alerts/stops.ts";
import { hosted, publicUrl } from "./core/env.ts";
import { operator, supportEmail } from "./operator.ts";

export const mailReady = () => Boolean(process.env.SMTP_URL && process.env.MAIL_FROM);

/**
 * One line below the words. A mail has room for a table, so there `rows` say the same as `text` in columns. `head` begins a part
 * of its own in a mail: what the part is called, and after it the names of the columns.
 */
export interface Line { text: string; url?: string; head?: string[]; rows?: { cells: string[] }[] }
export interface Message { subject: string; intro: string; /** The customer's own words, filled in. They stand in place of `intro`. */ body?: Part[]; lines: Line[]; footer?: string; link?: { label: string; url: string } }
/** `why` says why this person gets the message. On a hosted install every mail ends with it. `stop` is what `stopLink()` gives, for mails that somebody can do without. */
export interface Mail extends Message { why?: string; stop?: string }

const html = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Why somebody gets this, who sends it, what is done with their address, and how it ends. A self-hosted install writes to its own team, so it only says the last. */
function ending({ why, stop }: Mail): { text: string[]; html: string } {
  const who = hosted() ? operator() : undefined, about = hosted() ? [why, who && `${who.name}, ${who.address}`].filter(Boolean).join(" ") : "";
  const links = [...(stop ? [["Stop these mails", stop]] : []), ...(hosted() ? [["Privacy", `${publicUrl()}/privacy`]] : [])];
  if (!links.length) return { text: [], html: "" };
  return { text: ["", "--", ...(hosted() ? [about] : []), ...links.map(([label, url]) => `${label}: ${url}`)], html: `<p style="margin:24px 0 0;font-size:13px;color:#777">${[html(about), ...links.map(([label, url]) => `<a href="${html(url)}" style="color:#777">${label}</a>`)].filter(Boolean).join(" ")}</p>` };
}

/** The parts of a message: whatever stands under one heading, or under none. */
function partsOf(lines: Line[]): Line[][] { const parts: Line[][] = []; for (const line of lines) if (line.head || !parts.length) parts.push([line]); else parts.at(-1)!.push(line); return parts; }
/** What stands above a part in plain text, unless its first line begins with that anyway. */
const titleOf = ([{ head, text }]: Line[]): string[] => (head?.[0] && !text.startsWith(head[0]) ? [head[0]] : []);
const MUTED = "color:#666";
/** A table where the first line of a part has columns, and a list where it has none. Beside a number stands the one before it, a little quieter. */
function partHtml(part: Line[]): string {
  const [name = "", ...columns] = part[0].head ?? [], said = ({ text, url }: Line) => (url ? `<a href="${html(url)}" style="color:#1a1a1a">${html(text)}</a>` : html(text));
  if (!part[0].rows) {
    const title = name && `<p style="margin:0 0 6px;font-weight:500">${html(name)}</p>`;
    return title && part.length === 1 ? `${title}<p style="margin:0 0 16px">${said(part[0])}</p>` : `${title}<ul style="padding-left:18px;margin:0 0 16px">${part.map(line => `<li style="margin:0 0 6px">${said(line)}</li>`).join("")}</ul>`;
  }
  // Names of pages and campaigns can be one long word. Our own words break where they should.
  const cell = (tag: "th" | "td", text: string, i: number, look: string) => `<${tag}${tag === "th" ? ' scope="col"' : ""} align="${i ? "right" : "left"}"${i ? ' width="22%"' : ""} style="padding:6px 0${i ? " 6px 12px;white-space:nowrap" : name ? ";word-break:break-word" : ""}${look}">${html(text)}</${tag}>`;
  const head = [name, ...columns].map((text, i) => cell("th", text, i, i ? `;font-weight:400;font-size:13px;${MUTED}` : ";font-weight:500")).join("");
  const rows = part.flatMap(line => line.rows ?? []).map(({ cells }) => `<tr>${cells.map((text, i) => cell("td", text, i, `;border-top:1px solid #e6e6e6${name || !i ? "" : i === 1 ? ";font-weight:500" : `;${MUTED}`}`)).join("")}</tr>`).join("");
  // What stands in no row says something about all of them, so it comes below the table.
  const below = part.filter(line => !line.rows).map(said);
  return `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:0 0 ${below.length ? 8 : 20}px;font-size:15px;line-height:1.5;color:#1a1a1a;font-variant-numeric:tabular-nums"><tr>${head}</tr>${rows}</table>${below.length ? `<p style="margin:0 0 24px;color:#555">${below.join("<br>")}</p>` : ""}`;
}

export function renderEmail(message: Mail) {
  const end = ending(message), parts = partsOf(message.lines), intro = message.body ? asHtml(message.body) : html(message.intro).replace(/\n/g, "<br>");
  const list = parts.flatMap((part, i) => [...(i && [part, parts[i - 1]].some(one => one.length > 1 || titleOf(one).length) ? [""] : []), ...titleOf(part), ...part.map(line => `- ${line.text}${line.url ? ` (${line.url})` : ""}`)]).join("\n");
  // One empty line between what there is, and nothing for what is missing.
  const said = [message.body ? asText(message.body) : message.intro, list, message.footer, message.link && `${message.link.label}: ${message.link.url}`].filter(Boolean).join("\n\n"), text = [said || message.subject, ...end.text].join("\n");
  const body = `<div style="font-family:Inter,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px">
<p style="font-size:18px;font-weight:500;margin:0 0 8px">${html(message.subject)}</p>${intro && `<p style="margin:0 0 16px;color:#555">${intro}</p>`}
${parts.map(partHtml).join("\n")}
${message.footer ? `<p style="margin:0 0 16px;color:#555">${html(message.footer)}</p>` : ""}${message.link ? `<p style="margin:0"><a href="${html(message.link.url)}" style="color:#1a1a1a">${html(message.link.label)}</a></p>` : ""}${end.html}</div>`;
  return { subject: message.subject, text, html: body };
}

/** The library waits minutes for a mail server that does not answer. The other work of the round should not. */
const transport = () => nodemailer.createTransport({ url: process.env.SMTP_URL, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });

/** Sends one message, to several people as one mail that names them all. Throws when the mail server takes it for nobody. */
export async function sendMail(to: string | string[], message: Mail): Promise<void> {
  if (!mailReady()) throw new Error("Email needs SMTP_URL and MAIL_FROM on the server.");
  // As an object an address stays one address, whatever is in it. As text, the library would look for names and lists.
  await transport().sendMail({ from: process.env.MAIL_FROM, replyTo: supportEmail(), to: [to].flat().map(address => ({ name: "", address })), headers: stopHeaders(message.stop ?? ""), ...renderEmail(message) });
}

/** Asks the mail server whether it would take a message from us. Gives back what is wrong, or nothing. */
export const mailProblem = (): Promise<string | undefined> => transport().verify().then(() => undefined, error => (error instanceof Error ? error.message : String(error)));
