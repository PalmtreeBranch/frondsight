import { createHmac } from "node:crypto";
import { safeEqual } from "./secret.ts";

/**
 * Signatures of messages between servers. Whoever knows the secret can make one, so it shows who sent a message and that
 * nobody changed it. All of it is about the text exactly as it came: reading it as JSON and writing it again changes it.
 */
export type Key = string | Buffer;
/** How far a message can be from now, in seconds. After that, one that somebody copied is worth nothing. */
const FRESH = 300;

export const sign = (key: Key, text: string | Uint8Array, as: "hex" | "base64" = "hex") => createHmac("sha256", key).update(text).digest(as);

/** Whether one of the signatures that came was made with one of the keys. An empty key is no key: anybody could sign with it. */
export function signedBy(keys: (Key | null | undefined)[], text: string | Uint8Array, came: (string | null | undefined)[], as: "hex" | "base64" = "hex"): boolean {
  const given = came.slice(0, 20).filter(item => typeof item === "string" && item.length > 0) as string[];
  return keys.some(key => { if (!key?.length || !given.length) return false; const right = sign(key, text, as); return given.some(item => safeEqual(item, right)); });
}
/** Whether a time in seconds, as it stands in a header, is close enough to now. */
export const isFresh = (seconds: string | null | undefined, now = Date.now()) => /^\d{1,12}$/.test(seconds ?? "") && Math.abs(now / 1000 - Number(seconds)) <= FRESH;

/** The bytes behind a secret such as "whsec_MfKQ…", which stand there in base64. */
export const standardKey = (secret: string) => Buffer.from(secret.trim().replace(/^whsec_/, ""), "base64");
/**
 * Checks a message that came the way of Standard Webhooks, as Polar, Dodo and GitLab send them, and gives its id. The id stays
 * the same when a message is sent again, so it tells doubles. Null for a message that is too old, or that somebody else made.
 */
export function standardId(headers: Headers, body: string, keys: (Key | null | undefined)[], now = Date.now()): string | null {
  const id = headers.get("webhook-id"), time = headers.get("webhook-timestamp"), came = (headers.get("webhook-signature") ?? "").slice(0, 2_000).split(" ").flatMap(part => (part.startsWith("v1,") ? [part.slice(3)] : []));
  return id && id.length <= 200 && isFresh(time, now) && signedBy(keys, `${id}.${time}.${body}`, came, "base64") ? id : null;
}
/** The headers of a message that we send in the same way. */
export function standardHeaders(id: string, body: string, key: Key, at = new Date()): Record<string, string> {
  const time = String(Math.floor(at.getTime() / 1000));
  return { "webhook-id": id, "webhook-timestamp": time, "webhook-signature": `v1,${sign(key, `${id}.${time}.${body}`, "base64")}` };
}
