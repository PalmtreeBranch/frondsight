/**
 * Everything that decides what may be stored. The tracking script scrubs URLs before they leave the page, and the server
 * scrubs them again, because the server is the one that has to be right.
 */

const EMAIL = /[^\s@/?&=]+(?:@|%40)[^\s@/?&=]+\.[a-z]{2,}/i;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const SECRETISH_KEY = /^(e?-?mail|phone|mobile|tel|name|first_?name|last_?name|full_?name|address|password|token|secret|ssn|personnummer|ip|message|transcript|content)$/i;

/** Digits written the way people write phone or identity numbers. ISO dates, prices and plain counts pass. */
export function looksLikePhone(value: string): boolean {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}([T ]|$)/.test(text)) return false;
  if (!/^\+?[\d\s().-]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return false;
  return text.startsWith("+") || text.startsWith("0") || /[\s().-]/.test(text);
}

/** A number written inside a longer text, such as "call 070-123 45 67". */
const embedsPhone = (value: string) => (value.match(/(?:\+\d|\b0)[\d\s()-]{6,}\d/g) ?? []).some(part => part.replace(/\D/g, "").length >= 8);

export const looksPersonal = (value: string) => EMAIL.test(value) || looksLikePhone(value) || embedsPhone(value);

/** An opaque path segment is one that names a single thing or grants access to it, never a page. */
function isOpaque(segment: string): boolean {
  if (UUID.test(segment)) return true;
  if (/^\d{4,}$/.test(segment)) return true;
  if (/^[0-9a-f]{16,}$/i.test(segment)) return true;
  if (/^(ey[A-Za-z0-9_-]+\.)/.test(segment)) return true;
  if (/^[a-z]{2,6}_[A-Za-z0-9]{8,}$/.test(segment) && /\d/.test(segment)) return true;
  // Long and mixed: tokens look like this, slugs such as "how-to-choose-a-receptionist" do not.
  if (segment.length >= 16 && /\d/.test(segment) && /[A-Z]/.test(segment) && /[a-z]/.test(segment)) return true;
  if (segment.length >= 20 && !/[-_.]/.test(segment)) return true;
  return false;
}

/** Keeps the shape of a path and drops ids, tokens, query and hash. */
export function scrubPath(input: string): string {
  let path = input;
  try { path = new URL(input, "http://x").pathname; } catch { path = input.split(/[?#]/)[0]; }
  const segments = path.split("/").map(raw => {
    if (!raw) return "";
    let segment = raw;
    try { segment = decodeURIComponent(raw); } catch { /* keep the raw segment */ }
    if (looksPersonal(segment)) return ":redacted";
    if (isOpaque(segment)) return ":id";
    return segment.slice(0, 80);
  });
  const cleaned = segments.join("/").replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  return (cleaned.startsWith("/") ? cleaned : `/${cleaned}`).slice(0, 300);
}

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, "") || null; } catch { return null; }
}

export type Props = Record<string, string | number | boolean>;

/** Flat, short, bounded. With the guard on, keys that name personal data and values that look like it are left out. */
export function cleanProps(input: unknown, guard = true): { props: Props; dropped: string[] } {
  const props: Props = {}, dropped: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { props, dropped };
  let kept = 0;
  for (const [rawKey, value] of Object.entries(input)) {
    const key = rawKey.trim().slice(0, 64);
    if (!key || value === null || value === undefined) continue;
    if (kept >= 30 || !["string", "number", "boolean"].includes(typeof value) || (typeof value === "number" && !Number.isFinite(value))) { dropped.push(key); continue; }
    if (guard && (SECRETISH_KEY.test(key) || (typeof value === "string" && looksPersonal(value)))) { dropped.push(key); continue; }
    props[key] = typeof value === "string" ? value.slice(0, 200) : (value as number | boolean);
    kept++;
  }
  return { props, dropped };
}

/** Ids are opaque strings from your own system. An email address or a phone number is not an acceptable id. */
export function cleanId(value: unknown, guard = true): { id: string | null; rejected: boolean } {
  if (value === null || value === undefined || value === "") return { id: null, rejected: false };
  if (typeof value !== "string" && typeof value !== "number") return { id: null, rejected: true };
  const id = String(value).trim();
  if (!id || id.length > 128 || (guard && looksPersonal(id))) return { id: null, rejected: true };
  return { id, rejected: false };
}

export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().slice(0, 80);
  return name && !looksPersonal(name) ? name : null;
}

/** Campaign tags are free text that people type by hand, so an address in one is dropped too. */
export function cleanTag(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const tag = value.trim().slice(0, 120);
  return tag && !looksPersonal(tag) ? tag : null;
}
