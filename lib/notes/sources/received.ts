import { linkOf } from "../links.ts";
import { instant, line } from "../texts.ts";
import { isKind, READ, type Found } from "../types.ts";
import { dig, list, text } from "./shape.ts";

/**
 * The one address that takes everything else: our own form, a link alone from an automation, and the alert services, which are
 * known by their shape. What others wrote comes along with a link, a headline at most, and the word that was looked for. Their
 * own words are asked for when somebody opens the box, and of X there is nothing but the link.
 */
const isX = (link: string | null) => !!link && linkOf(link)?.service.id === "x";
const mention = ({ at, title, link, word }: { at: unknown; title?: unknown; link: string; word: string }): Found[] => (linkOf(link) ? [{ kind: "mention", at: instant(at), text: isX(link) ? "" : line(title, 200), link, ...(word ? { word: line(word, 60) } : {}) }] : []);

/** Null for a message that is not from one of them. */
function alert(body: unknown): Found[] | null {
  const read = (name: string) => text(body, name);
  if (typeof dig(body, "action") === "string" && dig(body, "data")) { const data = dig(body, "data"); return dig(body, "action") === "mention_created" ? mention({ at: dig(data, "timestamp"), title: dig(data, "title"), link: text(data, "url"), word: text(data, "keyword") }) : []; } // Octolens
  if (typeof dig(body, "item_url") === "string") return mention({ at: dig(body, "timestamp"), title: dig(body, "title"), link: read("item_url"), word: read("filter") }); // Syften
  if (typeof dig(body, "platform") === "string" && typeof dig(body, "link") === "string") return mention({ at: dig(body, "datetime"), link: read("link"), word: read("query").replace(/^keywords?: */i, "") }); // KWatch
  if (typeof dig(body, "content_html") === "string") { // F5Bot, which writes the word and the service in front of the headline
    const front = `${list(body, "tags").join(" - ")} - `, title = read("title");
    return mention({ at: dig(body, "date_published"), title: title.startsWith(front) ? title.slice(front.length) : title, link: read("url"), word: text(body, "tags", 0) });
  }
  const id = read("update_id"), headline = line(read("headline") || read("content"), 200), topic = line(read("topic_name"), 60);
  return id ? (headline ? [{ kind: "mention", at: instant(dig(body, "created_at")), text: headline, link: null, key: `ayewatch:${id}`, ...(topic ? { word: topic } : {}) }] : []) : null; // AyeWatch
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
