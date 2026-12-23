import { linkOf } from "../links.ts";
import { instant, line } from "../texts.ts";
import { isKind, READ, type Found } from "../types.ts";
import { dig, list, text } from "./shape.ts";

/**
 * The one address that takes everything else: our own form, a link alone from an automation, and the alert services, which are
 * known by their shape. What others wrote comes along with a link and a headline at most. Their words are asked for when
 * somebody opens the box, and of X there is nothing but the link.
 */
const mention = (at: unknown, title: unknown, link: string): Found[] => (linkOf(link) ? [{ kind: "mention", at: instant(at), text: isX(link) ? "" : line(title, 200), link }] : []);
const isX = (link: string | null) => !!link && linkOf(link)?.service.id === "x";

/** Null for a message that is not from one of them. */
function alert(body: unknown): Found[] | null {
  if (typeof dig(body, "action") === "string" && dig(body, "data")) return dig(body, "action") === "mention_created" ? mention(dig(body, "data", "timestamp"), dig(body, "data", "title"), text(body, "data", "url")) : []; // Octolens
  if (typeof dig(body, "item_url") === "string") return mention(dig(body, "timestamp"), dig(body, "title"), text(body, "item_url")); // Syften
  if (typeof dig(body, "platform") === "string" && typeof dig(body, "link") === "string") return mention(dig(body, "datetime"), "", text(body, "link")); // KWatch
  if (typeof dig(body, "content_html") === "string") return mention(dig(body, "date_published"), dig(body, "title"), text(body, "url")); // F5Bot
  const id = text(body, "update_id"), headline = line(text(body, "headline") || text(body, "content"), 200);
  return id ? (headline ? [{ kind: "mention", at: instant(dig(body, "created_at")), text: headline, link: null, key: `ayewatch:${id}` }] : []) : null; // AyeWatch
}

const KEY = 128;
/** Our own form: kind, time, text, link and key, each of them only if there is something to say. */
function own(body: unknown): Found[] {
  const said = dig(body, "time") ?? dig(body, "at"), at = instant(said), linked = linkOf(dig(body, "link") ?? dig(body, "url")), kind = dig(body, "kind"), key = text(body, "key").slice(0, KEY);
  const words = isX(linked?.link ?? null) ? "" : line(text(body, "text").slice(0, READ));
  // A time that nobody can read is no reason to write down another one.
  if (!words && !linked || said !== undefined && said !== null && said !== "" && !at) return [];
  return [{ kind: isKind(kind) && kind !== "source" ? kind : linked ? "mention" : "note", at: at ?? linked?.at ?? null, text: words, link: linked?.link ?? null, ...(key ? { key } : {}) }];
}

/** The notes in a message, at most a hundred of them. One that cannot be read gives none, and nothing is wrong with that. */
export const fromMessage = (body: unknown): Found[] => (Array.isArray(body) ? list(body).slice(0, 100) : [body]).flatMap(one => alert(one) ?? own(one));

/** A message as it came: JSON, a form as many tools send it, or nothing but an address. */
export function bodyOf(raw: string, type: string | null): unknown {
  if (/^application\/x-www-form-urlencoded/i.test(type ?? "")) {
    const form = Object.fromEntries(new URLSearchParams(raw));
    // GitHub can send its JSON in a field of a form.
    return typeof form.payload === "string" ? bodyOf(form.payload, null) : form;
  }
  try { return JSON.parse(raw); } catch { return /^\s*https?:\/\/\S+\s*$/.test(raw) ? { link: raw.trim() } : undefined; }
}
