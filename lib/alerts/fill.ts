import { cleanText } from "../ingest/privacy.ts";

/**
 * Messages in the customer's own words, with fields such as {{account}}. What a field holds can come from anybody on the
 * internet: a campaign is whatever stood behind "utm_campaign=" in an address. So the words are filled in one pass, nothing that
 * was filled in is looked through again, and what comes out are pieces of text. Each place writes them in its own way below, so
 * that a piece stays text there: it cannot ping anybody, become a link or change how the rest looks.
 */
export interface Part { text: string; /** Where it leads. Only addresses of our own. */ url?: string; /** It was filled in, so nobody here wrote it. */ filled?: true }

/** `none` stands there when it is not known, in the middle of a sentence. `example` is for a preview before anything has happened. */
export const FIELDS = {
  event: { label: "What happened", none: "something", example: "Signed up" },
  account: { label: "Account", none: "somebody unknown", example: "acct_1024" },
  amount: { label: "Amount", none: "an unknown amount", example: "EUR 49.00" },
  plan: { label: "Plan", none: "no plan", example: "Growth" },
  source: { label: "Source", none: "an unknown source", example: "news.example.com" },
  channel: { label: "Channel", none: "an unknown channel", example: "Referral" },
  medium: { label: "Medium", none: "no medium", example: "email" },
  campaign: { label: "Campaign", none: "no campaign", example: "spring-sale" },
  content: { label: "Ad or link", none: "no ad", example: "blue-button" },
  term: { label: "Search term", none: "no search term", example: "analytics" },
  country: { label: "Country", none: "an unknown country", example: "Sweden" },
  region: { label: "Region", none: "an unknown region", example: "Skåne" },
  city: { label: "City", none: "an unknown city", example: "Malmö" },
  device: { label: "Device", none: "an unknown device", example: "Mobile" },
  browser: { label: "Browser", none: "an unknown browser", example: "Safari" },
  os: { label: "System", none: "an unknown system", example: "iOS" },
  page: { label: "Page", none: "an unknown page", example: "/pricing" },
  first_visit: { label: "First visit", none: "an unknown day", example: "2 December" },
  time: { label: "When it happened", none: "an unknown time", example: "23 December, 14:05" },
  site: { label: "Site", none: "your site", example: "Shop" },
  link: { label: "Link", none: "FrondSight", example: "https://example.com/s1/accounts/acct_1024" },
} as const satisfies Record<string, { label: string; none: string; example: string }>;
export type Field = keyof typeof FIELDS;
/** What is known, already written the way people read it: an amount with its currency, a day in the time zone of the site. `link` is an address of this install. */
export type Values = { [field in Field]?: string | number | null } & { /** Properties of the event, for {{property:its name}}. */ properties?: Record<string, unknown> | null };
/** For a preview without an event. */
export const EXAMPLES = Object.fromEntries(Object.entries(FIELDS).map(([name, { example }]) => [name, example])) as Record<Field, string>;

const isField = (name: string): name is Field => Object.hasOwn(FIELDS, name);
const PROPERTY = /^property:\s*(.{1,64})$/u, MARK = /\{\{([^{}]{1,100})\}\}/g;
const SUBJECT = 150, TEXT = 2_000, VALUE = 200, FILLED = 4_000;
const shorten = (text: string, most: number) => { const letters = [...text]; return letters.length > most ? `${letters.slice(0, most - 1).join("").trimEnd()}…` : text; };

/** What people who know other tools write, and what it is called here. */
const OTHERS: Record<string, Field> = {
  goal: "event", user: "account", customer: "account", id: "account", price: "amount", revenue: "amount", value: "amount", currency: "amount", referrer: "source", ref: "source", via: "source", utm_source: "source",
  utm_medium: "medium", utm_campaign: "campaign", utm_content: "content", utm_term: "term", system: "os", url: "page", path: "page", date: "time", day: "time", hostname: "site", domain: "site", website: "site",
};
/** How many letters are wrong, up to three. */
function apart(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1])); row = next; }
  return Math.min(3, row[b.length]);
}
const meant = (name: string): Field | undefined => { const lower = name.toLowerCase().replace(/[\s-]+/g, "_"); return isField(lower) ? lower : OTHERS[lower] ?? (Object.keys(FIELDS) as Field[]).find(field => apart(lower, field) <= (field.length > 5 ? 2 : 1)); };
const said = (name: string) => `{{${shorten(name, 40)}}}`;

/**
 * The words of an alert, checked before they are stored. Empty stays empty, for the words that come with FrondSight. Otherwise
 * it throws a sentence that names each field that does not exist, and the one that was probably meant.
 */
export function checkWords(value: unknown, what: "subject" | "text"): string {
  if (value !== null && value !== undefined && typeof value !== "string") throw new Error(`The ${what} has to be text.`);
  const all = cleanText((value ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n"), 100_000), text = (what === "subject" ? all.replace(/\s+/g, " ") : all).trim(), most = what === "subject" ? SUBJECT : TEXT, length = [...text].length;
  if (length > most) throw new Error(`The ${what} can have ${most.toLocaleString("en")} letters, and this one has ${length.toLocaleString("en")}.`);
  const wrong = [...new Set([...text.matchAll(MARK)].map(match => match[1].trim()).filter(name => !isField(name) && !PROPERTY.test(name)))];
  if (wrong.length > 1) throw new Error(`There are no fields ${new Intl.ListFormat("en").format([...wrong.slice(0, 5).map(said), ...(wrong.length > 5 ? [`${wrong.length - 5} more`] : [])])}. Choose from the list of fields.`);
  if (wrong.length) {
    if (/^(first_?|last_?|full_?)?name$|^e?-?mail|^phone/i.test(wrong[0])) throw new Error(`FrondSight does not know names, email addresses or phone numbers, so there is no field ${said(wrong[0])}. Use {{account}}, the id from your own system.`);
    const right = meant(wrong[0]);
    throw new Error(`There is no field ${said(wrong[0])}. ${right ? `Did you mean {{${right}}}?` : "Choose from the list of fields."}`);
  }
  const rest = text.replace(MARK, ""), single = /\{\s*([\w:]+)\s*\}/.exec(rest)?.[1];
  if (single && isField(single)) throw new Error(`Write {{${single}}} with two braces on each side.`);
  if (/\{\{|\}\}/.test(rest) || /\{\{\{|\}\}\}/.test(text)) throw new Error("There are braces that belong to no field. A field looks like this: {{account}}.");
  return text;
}

/** One line of plain text, or nothing. */
function clean(value: unknown): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value))) return "";
  return shorten(cleanText(String(value).slice(0, 4 * VALUE), 4 * VALUE).replace(/\s+/g, " ").trim(), VALUE);
}
/** Whether a sentence begins there, so that what stands in for a missing value begins it with a capital. */
const begins = (words: string, at: number) => { const before = words.slice(Math.max(0, at - 8), at); return !words.slice(0, at).trim() || /[.!?]\s+$|\n\s*$/.test(before); };
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/**
 * Fills the words in one pass. A field without a value says so in words, and the whole is cut before it gets too long for any
 * place. `locked` is for a phone, where whoever picks it up reads along: what happened stands there, with plan and amount, and
 * which account it was and what your own properties say is behind the tap.
 */
export function fill(words: string, values: Values, locked = false): Part[] {
  const parts: Part[] = [];
  let at = 0, room = FILLED;
  const add = (part: Part) => {
    if (!part.text || room <= 0) return;
    const text = shorten(part.text, room);
    room -= [...text].length;
    parts.push({ ...part, text });
  };
  for (const match of words.matchAll(MARK)) {
    const name = match[1].trim(), property = PROPERTY.exec(name)?.[1].trim(), start = begins(words, match.index);
    add({ text: words.slice(at, match.index) });
    at = match.index + match[0].length;
    if (locked && (property || name === "account" || name === "link")) { const text = property ? "something" : name === "account" ? "somebody" : "FrondSight"; add({ text: start ? capital(text) : text }); continue; }
    if (name === "link" && isOwn(values.link)) { add({ text: "Open it in FrondSight", url: String(values.link) }); continue; }
    // A field that did not pass the check stays as it was written, so that somebody notices.
    if (!property && !isField(name)) { add({ text: match[0] }); continue; }
    const found = clean(property ? (values.properties && Object.hasOwn(values.properties, property) ? values.properties[property] : undefined) : name === "link" ? undefined : values[name as Field]);
    if (found) { add({ text: found, filled: true }); continue; }
    const none = property ? "not given" : FIELDS[name as Field].none;
    add({ text: start ? capital(none) : none });
  }
  add({ text: words.slice(at) });
  return parts;
}
const isOwn = (url: unknown): url is string => typeof url === "string" && url.length <= 2_000 && /^https?:\/\/[^\s<>"]+$/.test(url);
/** For a subject, which is one line of text without links. */
export const fillLine = (words: string, values: Values, locked = false): string => shorten(fill(words, values, locked).map(part => (part.url ? part.url : part.text)).join("").replace(/\s+/g, " ").trim(), 200);

/**
 * Mail programs and chats guess at addresses, and make links of them. After every sign in something that looks like one stands
 * a mark that nobody sees and that ends such a guess. Two fields can stand side by side, so half an address counts as one too.
 * Everything else stays exactly as it is, so an id can be copied.
 */
export const noLink = (text: string): string => (/:\/\/|@|\.(?:\p{L}|$)/iu.test(text) ? text.replace(/(?<=[\p{P}\p{N}])(?=[^\s\p{M}]|$)/gu, "\u200c") : text);
const safely = (part: Part) => (part.filled ? noLink(part.text) : part.text);
const SIGNS: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, sign => SIGNS[sign]);
/** The lines of a text, each with its pieces. */
export function linesOf(parts: Part[]): Part[][] {
  const lines: Part[][] = [[]];
  for (const part of parts) part.text.split("\n").forEach((text, i) => { if (i) lines.push([]); if (text) lines.at(-1)!.push({ ...part, text }); });
  return lines;
}

/** For JSON, where nothing has a meaning: exactly what it says. */
export const asJson = (parts: Part[]): string => parts.map(part => part.url ?? part.text).join("");
/** For the part of a mail that is plain text. */
export const asText = (parts: Part[]): string => parts.map(part => part.url ?? safely(part)).join("");
/** For the other part. It goes inside a paragraph. */
export const asHtml = (parts: Part[]): string => parts.map(part => { const text = escapeHtml(safely(part)).replace(/\n/g, "<br>"); return part.url ? `<a href="${escapeHtml(part.url)}" style="color:inherit">${text}</a>` : text; }).join("");
/** Pieces of a `rich_text_section`. Slack looks for no signs in these, and "*", "_" and "<!channel>" are nothing but letters. */
export const asSlack = (parts: Part[], bold = false): object[] => parts.map(part => ({ ...(part.url ? { type: "link", url: part.url } : { type: "text" }), text: safely(part), ...(bold ? { style: { bold: true } } : {}) }));
/** Discord reads Markdown everywhere, and a backslash takes the meaning of a sign away. Some signs have one only where a line begins. */
export const asDiscord = (parts: Part[]): string => parts.map(part => { const text = noMarkdown(safely(part)); return part.url ? `[${text}](<${part.url}>)` : text; }).join("").replace(/^([^\S\n]*)([-+])/gm, "$1\\$2").replace(/^([^\S\n]*\d+)(\.)/gm, "$1\\$2");
const noMarkdown = (text: string) => text.replace(/[\\*_~`|<>[\]()#:@]/g, "\\$&");
/** Runs of a `RichTextBlock`, which knows no Markdown. What it does know are dates in two braces, so no two stand together. */
export const asTeams = (parts: Part[], bold = false): object[] => parts.map(part => ({ type: "TextRun", text: safely(part).replace(/\{(?=\{)/g, "{\u200c"), ...(bold ? { weight: "Bolder" } : {}), ...(part.url ? { selectAction: { type: "Action.OpenUrl", url: part.url } } : {}) }));
