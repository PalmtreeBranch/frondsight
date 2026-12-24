/**
 * Everything that decides what may be stored. The tracking script scrubs URLs before they leave the page, and the server
 * scrubs them again, because the server is the one that has to be right.
 *
 * Strangers choose what arrives here, so every text is cut before it is searched and every search has an upper bound.
 */
import { tidyTag } from "../links.ts";

/** Text is searched a little past the point where it is cut, so an address that crosses the cut is still seen. */
const MARGIN = 320;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Postgres refuses NUL and half characters, and marks that change the reading direction can make a text lie about itself. */
export function cleanText(value: string, max: number): string {
  const cut = value.slice(0, max), last = cut.charCodeAt(cut.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut).replace(CONTROL, "").toWellFormed();
}

const EMAIL = /[^\s@/?&=](?:@|%40)[^\s@/?&=]{1,255}\.[a-z]{2,}/i;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const DAY = String.raw`(?:(?:19|20)\d\d[-. ](?:0?[1-9]|1[0-2])[-. ](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-. ](?:0?[1-9]|[12]\d|3[01])[-. ](?:19|20)\d\d)`;
/** A date, a stretch of dates, or a year and a number such as 2026-0042. */
const DATES = new RegExp(String.raw`^(?:${DAY}(?:\s?-\s?${DAY})?|(?:19|20)\d\d-\d{4})$`);
const DOTTED = /^(?:\d{3}\.\d{3}\.\d{4}|0\d(?:\.\d\d){4})$/;
const ADDRESS = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
/**
 * An address of the newer kind, and one of the older kind written like it: many servers say ::ffff:203.0.113.9 of a visitor.
 * Those of visitors begin with 2 or 3, and those inside an office with fc, fd or fe80. A date, a time and ids such as "12::34"
 * have colons too, and stay.
 */
const NEWER = /^(?:(?=.*::|(?:[^:]*:){7})(?:[23][0-9a-f]{3}|f[cd][0-9a-f]{2}|fe80:?):[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){1,6}(?:%\w+)?|::ffff:(?:\d{1,3}\.){3}\d{1,3})$/i;
const IDENTITY = /^(?:\d\d)?\d\d(?:0\d|1[0-2])[0-9]\d[-+]\d{4}$/;
const EMBEDDED = /(?<![\w-])(?:\+\d|0{1,2}[1-9])[\d\s()-]{5,30}\d(?![\w-])/g;

/**
 * Digits written the way people write phone or identity numbers. Dates, versions, prices and plain counts pass.
 * For an id the rule is looser, because a refused id loses the event: a dash alone may be your own way to number things.
 */
export function looksLikePhone(value: string, id = false): boolean {
  const text = value.trim();
  if (text.length > 40 || !/^\+?[\d\s().-]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, "").length;
  if (digits < 8 || digits > 15 || DATES.test(text)) return false;
  if (/^(?:\+\d|0{1,2}[1-9])/.test(text) && !(text.includes(".") && /^[\d.]+$/.test(text))) return true;
  if (text.includes(".") && /^[\d.]+$/.test(text)) return DOTTED.test(text) || ADDRESS.test(text);
  return id ? /[\s()]/.test(text) || IDENTITY.test(text) : /[\s().-]/.test(text) && !/^0-/.test(text) && !/^000/.test(text);
}

const hasEmail = (text: string) => (text.includes("@") || text.includes("%40")) && EMAIL.test(text);
/** A number written inside a longer text, such as "call 070-123 45 67". */
const embedsPhone = (text: string) => (text.replace(UUIDS, " ").match(EMBEDDED) ?? []).some(part => { const digits = part.replace(/\D/g, "").length; return digits >= 8 && digits <= 15 && !DATES.test(part.trim()); });

/** An address with fewer than eight digits, such as 1.2.3.4, can be a version. An id is never one. */
const looksLikeAddress = (text: string, id: boolean) => NEWER.test(text) || (id && ADDRESS.test(text));

/** Reads at most the first 2,000 characters. Callers that keep more than that do not exist. */
export function looksPersonal(value: string, id = false): boolean {
  const text = value.slice(0, 2_000);
  return !UUID.test(text) && (hasEmail(text) || looksLikePhone(text, id) || embedsPhone(text) || looksLikeAddress(text.trim(), id));
}

/** A piece of an address that is a long number in hex. The words beside it stay: "blue-rope-507f1f77bcf86cd799439011" is a page. */
const CODE = /(?<=^|[-_.~])[0-9a-f]{16,}(?=$|[-_.~])/gi;

/** An opaque path segment is one that names a single thing or grants access to it, never a page. */
function isOpaque(segment: string): boolean {
  if (UUID.test(segment)) return true;
  if (/^\d{4,}$/.test(segment)) return !/^(?:19|20)\d\d$/.test(segment);
  if (/^[0-9a-f]{16,}$/i.test(segment)) return true;
  // A code with a time tied to it: Shopify's links to a new account (code-time) and Django's links for a new password (time-code).
  if (segment.search(CODE) >= 0 && !segment.split(/[-_.~]/).some(part => /^\p{L}{3,}$/u.test(part))) return true;
  if (/^(ey[A-Za-z0-9_-]+\.)/.test(segment)) return true;
  // What the script hands from one host to another. It takes it out of the address by itself.
  if (/^frondsight_id_/.test(segment)) return true;
  if (/^[a-z]{2,6}_[A-Za-z0-9]{8,}$/.test(segment) && /\d/.test(segment)) return true;
  // Long and mixed: tokens look like this, slugs such as "how-to-choose-a-receptionist" do not.
  if (segment.length >= 16 && /\d/.test(segment) && /[A-Z]/.test(segment) && /[a-z]/.test(segment)) return true;
  // One long word is a token when it has digits or capitals inside. "internationalization" is a page.
  if (segment.length >= 20 && !/[-_.]/.test(segment)) return segment.length >= 40 || /\d/.test(segment) || /[A-Z]/.test(segment.slice(1));
  return false;
}

/** Keeps the shape of a path and drops ids, tokens, query and hash. */
export function scrubPath(input: string): string {
  // Cut at a slash, so half an id at the end can never pass for a page.
  const given = input.length > 2_000 ? input.slice(0, Math.max(1, input.lastIndexOf("/", 2_000))).slice(0, 2_000) : input;
  let path = given;
  try { path = new URL(given, "http://x").pathname; } catch { path = given.split(/[?#]/)[0]; }
  const segments = path.split("/").map(raw => {
    if (!raw) return "";
    let segment = raw;
    try { segment = decodeURIComponent(raw); } catch { /* keep the raw segment */ }
    if (isOpaque(segment)) return ":id";
    if (looksPersonal(segment)) return ":redacted";
    return cleanText(segment.replace(CODE, ":id"), 80);
  });
  const cleaned = segments.join("/").replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  return cleanText(cleaned.startsWith("/") ? cleaned : `/${cleaned}`, 300);
}

export function hostOf(url: unknown): string | null {
  if (typeof url !== "string" || !url || url.length > 4_000) return null;
  try { const host = new URL(url).hostname.toLowerCase().replace(/^www\./, ""); return host && host.length <= 253 ? host : null; } catch { return null; }
}

const words = (list: string) => new Set(list.split(" "));
/** A key ends with what its value is: guest_name, contactEmail, "Phone number". The lists hold English and Swedish. */
const PRIVATE = words("email mail epost phone telephone telefon mobile mobil cell tel fax address adress password passwd pwd token secret ssn personnummer personnr passport ip dob birthday birthdate message transcript content body note notes comment comments jwt cookie authorization iban firstname lastname fullname middlename surname forename nickname username förnamn efternamn namn phonenumber mobilenumber emailaddress ipaddress postaladdress streetaddress apikey accesstoken "
  + "telefonnummer telefonnr mobilnummer mobilnr mejl epostadress postadress mejladress mailadress gatuadress hemadress fornamn meddelande meddelanden kommentar kommentarer anteckning anteckningar");
/** These only make "name" personal when they come before it. A plan, a step, a feature and a company have a name too. */
const NAMED = words("guest customer client user first last full middle given family contact owner account caller lead person member staff employee author sender recipient patient student parent child driver host buyer seller billing shipping nick legal business display real maiden");
const NUMBERED = words("phone mobile mobil cell tel telephone telefon fax personal identity passport card bank iban security social ssn id");
const KEYED = words("api secret private access auth encryption signing");
const DIGITS = words("phone telephone telefon mobile mobil cell tel fax ssn personnummer personnr passport dob birthday birthdate phonenumber mobilenumber telefonnummer telefonnr mobilnummer mobilnr number nr no");

function privateKey(key: string, value: unknown): boolean {
  if (typeof value === "boolean" || /^utm_/i.test(key)) return false;
  const parts = key.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean);
  const last = parts.at(-1) ?? "", before = parts.at(-2) ?? "";
  const named = PRIVATE.has(last) || (last === "name" && (!before || NAMED.has(before))) || (["number", "nr", "no", "num"].includes(last) && NUMBERED.has(before)) || (last === "key" && KEYED.has(before)) || (last === "mail" && before === "e") || (last === "post" && before === "e");
  // "messages: 14" and "tokens: 1200" are counts. Only a long number under a phone or identity key says who someone is.
  return named && (typeof value !== "number" || (DIGITS.has(last) && Math.abs(value) >= 100_000));
}

/** Whether a column or a property with this name would hold something about a person, such as text under "email". */
export const namesPerson = (key: string) => privateKey(key, "");

export type Props = Record<string, string | number | boolean>;

/** The most properties of one event, and the most characters of one of them. The agreement and the guides name both. */
export const PROPERTIES = 30, LONGEST = 255;
/** Counted the way people count: an emoji is one character. */
const isLong = (text: string) => text.length > LONGEST && [...text].length > LONGEST;
/** Why a property was left out: it can name a person, it is a long text, it is no plain value, or there are too many. */
export type Left = "personal" | "long" | "kind" | "many";

/**
 * Flat, short, bounded. With the guard on, keys that name personal data, values that look like it and long texts are left out
 * whole: a long text is nearly always something that a person wrote. `why` is only there when something was dropped.
 */
export function cleanProps(input: unknown, guard = true): { props: Props; dropped: string[]; why?: Map<string, Left> } {
  const props: Props = {}, dropped = new Map<string, Left>();
  if (!input || typeof input !== "object" || Array.isArray(input)) return { props, dropped: [] };
  let kept = 0, seen = 0;
  for (const rawKey in input) {
    if (++seen > 200) break;
    const value = (input as Record<string, unknown>)[rawKey], key = cleanText(rawKey.slice(0, 200).trim(), 64);
    if (!key || value === null || value === undefined) continue;
    const text = typeof value === "string" ? value.slice(0, 2 * LONGEST + MARGIN) : null;
    if (!["string", "number", "boolean"].includes(typeof value) || (typeof value === "number" && !Number.isFinite(value))) { dropped.set(key, "kind"); continue; }
    if (guard) {
      const left = privateKey(key, value) || looksPersonal(rawKey.slice(0, 200)) ? "personal" : text === null ? null : isLong(text) ? "long" : looksPersonal(text) ? "personal" : null;
      if (left) { dropped.set(looksPersonal(key) ? "(a personal key)" : key, left); continue; }
    }
    if (kept >= PROPERTIES) { dropped.set(key, "many"); continue; }
    // "__proto__" would set the prototype instead of a property.
    Object.defineProperty(props, key, { value: text === null ? value : cleanText(isLong(text) ? [...text].slice(0, LONGEST).join("") : text, 2 * LONGEST), enumerable: true, writable: true, configurable: true });
    kept++;
  }
  return { props, dropped: [...dropped.keys()], ...(dropped.size && { why: dropped }) };
}

/** Ids are opaque strings from your own system. An email address, an IP address or a phone number is not an acceptable id. */
export function cleanId(value: unknown, guard = true): { id: string | null; rejected: boolean } {
  if (value === null || value === undefined || value === "") return { id: null, rejected: false };
  if (typeof value !== "string" && typeof value !== "number") return { id: null, rejected: true };
  const raw = String(value).slice(0, 200).trim(), id = cleanText(raw, 200);
  if (!raw) return { id: null, rejected: false };
  if (!id || id.length > 128 || (guard && looksPersonal(id, true))) return { id: null, rejected: true };
  return { id, rejected: false };
}

/** Whom a message from a server is about. Both ways of writing the names are common. */
export interface NamesIds { accountId?: unknown; account_id?: unknown; userId?: unknown; user_id?: unknown }
export const idsOf = (input: NamesIds, guard = true) => ({ account: cleanId(input.accountId ?? input.account_id, guard), user: cleanId(input.userId ?? input.user_id, guard) });

export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.slice(0, 80 + MARGIN), name = cleanText(text.trim(), 80).replace(/\s+/g, " ").trim();
  return name && !looksPersonal(text) ? name : null;
}

/** Campaign tags are free text that people type by hand, so an address in one is dropped too. */
export function cleanTag(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.slice(0, 120 + MARGIN), tag = cleanText(text.trim(), 120).trim();
  return tag && !looksPersonal(text) ? tag : null;
}
/** Written the way the link builder writes them, so "Spring Sale" from an ad account and "spring-sale" from a link are one campaign. */
export function cleanCampaign(value: unknown): string | null { const tag = cleanTag(value); return tag && tidyTag(tag); }
