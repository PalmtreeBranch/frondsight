import { asDiscord, asJson, asSlack, asTeams, linesOf, type Part } from "../alerts/fill.ts";
import type { Message } from "../mail.ts";

/**
 * One message in the shape of each place it can go to. Names of campaigns, accounts and pages come from anybody on the internet,
 * so everything goes through `lib/alerts/fill.ts`, where it stays text: it pings nobody, is no link and changes no format.
 */
export interface Note extends Message { /** The customer's own words, filled in. They stand in place of `intro`. */ body?: Part[] }

/** A text of ours can hold a name from outside, so all of it counts as one. */
const said = (text: string, url?: string): Part => ({ text, url, filled: true });
/** Cuts a text to so many letters. A link stays whole or goes, because half of one would lead somewhere else. */
function cut(parts: Part[], letters: number): Part[] {
  const kept: Part[] = [];
  for (const part of parts) {
    const length = [...part.text].length;
    if (length <= letters) { kept.push(part); letters -= length; continue; }
    kept.push({ ...part, url: undefined, text: `${part.url ? "" : [...part.text].slice(0, letters).join("").trimEnd()}…` });
    break;
  }
  return kept;
}
const short = (text: string, most: number) => { const letters = [...text.slice(0, 2 * most)]; return letters.length > most || text.length > 2 * most ? `${letters.slice(0, most - 1).join("").trimEnd()}…` : text; };
const reachable = (url: string | undefined) => (url && url.length <= 2_000 ? url : undefined);
/** A name from outside can have any length, so each text is cut once, before anything is written and measured. */
const bounded = (note: Note): Note => ({
  ...note, subject: short(note.subject, 200), intro: short(note.intro, 4_000), body: note.body && cut(note.body, 4_000), footer: note.footer && short(note.footer, 1_000), link: note.link && reachable(note.link.url) ? { label: short(note.link.label, 100), url: note.link.url } : undefined,
  lines: note.lines.filter(line => line.text).map(line => ({ text: short(line.text, 1_000), url: reachable(line.url) })),
});
interface Laid { subject: Part[]; head: Part[]; list: Part[]; foot: Part[][] }
function lay(note: Note, most: number, letters: number): Laid {
  const left = note.lines.length - most;
  return {
    subject: [said(note.subject || "FrondSight")], head: cut(note.body ?? (note.intro ? [said(note.intro)] : []), letters), list: note.lines.slice(0, most).map(line => said(line.text, line.url)),
    foot: [...(left > 0 ? [[said(`${left} more did not fit here.`)]] : []), ...(note.footer ? [[said(note.footer)]] : []), ...(note.link ? [[{ text: note.link.label, url: note.link.url }]] : [])],
  };
}
/** Writes a message so that it fits. First whole lines go from the end of the list, then the end of the text. */
function fit<T>(whole: Note, write: (laid: Laid) => T, size: (written: T) => number, most: number): T {
  const note = bounded(whole);
  for (let lines = Math.min(200, note.lines.length), letters = 4_000; ;) {
    const written = write(lay(note, lines, letters));
    if (size(written) <= most || letters < 50) return written;
    if (lines) lines = Math.floor(lines * .8); else letters = Math.floor(letters * .8);
  }
}
const letters = (value: unknown) => JSON.stringify(value).length;
/** Everything as plain text, for where nothing else is known. */
const plainly = ({ subject, head, list, foot }: Laid, part: (parts: Part[]) => string) => [part(subject), ...(head.length ? [part(head)] : []), ...list.map(line => `• ${part([line])}`), ...foot.map(part)].join("\n");

const slackText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/**
 * For an incoming webhook of Slack. The pieces of a `rich_text` block are named one by one, and Slack looks for no signs in them.
 * `text` is what a phone shows. Slack does look there, so "&", "<" and ">" are escaped the way it asks.
 */
export function slackBody(note: Note) {
  const section = (elements: object[]) => ({ type: "rich_text_section", elements });
  const text = slackText(short(note.subject || "FrondSight", 200));
  return fit(note, ({ subject, head, list, foot }) => ({
    text, mrkdwn: false, parse: "none", unfurl_links: false, unfurl_media: false,
    blocks: [{ type: "rich_text", elements: [section(asSlack(subject, true)), ...(head.length ? [section(asSlack(head))] : []), ...(list.length ? [{ type: "rich_text_list", style: "bullet", elements: list.map(line => section(asSlack([line]))) }] : []), ...foot.map(line => section(asSlack(line)))] }],
  }), letters, 12_000);
}
/** The same with nothing in it that could be refused, for when the first shape was. */
export const slackPlain = (note: Note) => fit(note, laid => ({ text: slackText(plainly(laid, parts => parts.map(part => (part.url ? `${part.text}: ${part.url}` : part.text)).join(""))), mrkdwn: false, parse: "none", unfurl_links: false, unfurl_media: false }), letters, 12_000);

/** Discord takes 2,000 letters in `content`, which is also what a phone shows, and 4,096 in an embed. Without `allowed_mentions` it would ping whoever a text names. */
const discordText = (parts: Part[]) => asDiscord(parts.map(part => (part.url ? { ...part, text: part.text.replace(/\[/g, "(").replace(/\]/g, ")"), url: part.url.replace(/[()<>\\\s]/g, sign => `%${sign.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`) } : part)));
export const discordBody = (note: Note) => fit(note, ({ subject, head, list, foot }) => {
  const description = [...(head.length ? [discordText(head)] : []), ...list.map(line => `• ${discordText([line])}`), ...foot.map(discordText)].join("\n");
  return { content: `**${discordText(cut(subject, 200))}**`, ...(description.trim() ? { embeds: [{ description }] } : {}), allowed_mentions: { parse: [] } };
}, body => body.embeds?.[0].description.length ?? 0, 4_096);
export const discordPlain = (note: Note) => fit(note, laid => ({ content: plainly(laid, discordText), allowed_mentions: { parse: [] } }), body => body.content.length, 2_000);

/** An Adaptive Card, as the workflows of Teams take it, up to 28 KB. `TextBlock` would read Markdown, so each line is a `RichTextBlock`. */
export function teamsBody(note: Note) {
  const block = (parts: Part[], over: object = {}) => ({ type: "RichTextBlock", inlines: asTeams(parts), ...over });
  return fit(note, ({ subject, head, list, foot }) => ({
    type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.2", msteams: { width: "Full" },
      body: [
        { type: "RichTextBlock", inlines: (asTeams(subject, true) as object[]).map(run => ({ ...run, size: "Medium" })) },
        ...linesOf(head).filter(line => line.length).map((line, i) => block(line, i ? { spacing: "Small" } : {})), ...list.map(line => block([{ text: "• " }, line], { spacing: "Small" })), ...foot.map(line => block(line)),
      ],
    } }],
  }), body => Buffer.byteLength(JSON.stringify(body)), 24_000);
}

/** What another program gets, by the rules of Standard Webhooks: what happened, when, and everything about it. */
export interface Happening { /** Such as `alert.payment`. */ type: string; at: Date; site: { id: string; name: string }; /** What is known, by its names: the account, the amount, the plan. */ about?: Record<string, unknown> }
export function ownBody({ type, at, site, about }: Happening, given?: Note): string {
  const note = given && bounded(given);
  const write = (known?: Record<string, unknown>) => fit(note ?? { subject: "", intro: "", lines: [] }, laid => JSON.stringify({
    type, timestamp: at.toISOString(),
    data: { ...known, ...(note && laid.list.length < note.lines.length ? { shortened: true } : {}), site: { id: site.id, name: site.name }, ...(note ? { message: { subject: note.subject, text: asJson(laid.head), lines: laid.list.map(({ text, url }) => ({ text, ...(url ? { url } : {}) })), ...(note.footer ? { footer: note.footer } : {}), ...(note.link ? { url: note.link.url } : {}) } } : {}) },
  }), body => Buffer.byteLength(body), 20_000);
  const whole = write(about);
  return Buffer.byteLength(whole) <= 20_000 ? whole : write({ shortened: true });
}
