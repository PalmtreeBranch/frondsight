import { publicUrl } from "../core/env.ts";
import { askedToWait, callOut, OutsideProblem, readAddress } from "../core/outside.ts";
import { hmac } from "../core/secret.ts";
import type { Outcome } from "../hooks/outcome.ts";
import { printable } from "../operator-notes.ts";
import { supportEmail } from "../operator.ts";
import { encryptPush, goodKeys, headerFor, pushKeys } from "./crypto.ts";

/** What a browser hands out when somebody switches messages on. Whoever has all three can write to that device, so it is a secret. */
export interface Address { endpoint: string; p256dh: string; auth: string }

/**
 * The services that carry messages for the makers of browsers. The address comes out of a browser, so without this list the
 * server could be made to call anybody. Samsung Internet, Edge on a phone, Brave and Opera use Google's.
 */
export const MAKERS = ["fcm.googleapis.com", "jmt17.google.com", "*.push.services.mozilla.com", "*.push.apple.com", "*.notify.windows.com"];
const maker = (endpoint: string) => { const host = new URL(endpoint).hostname; return host.endsWith("mozilla.com") ? "Mozilla" : host.endsWith("apple.com") ? "Apple" : host.endsWith("windows.com") ? "Microsoft" : "Google"; };

/** Whether a page at this address may ask for messages. Browsers allow it over https, and on this very machine. */
const isSafe = (url: string) => /^https:\/\/|^http:\/\/(localhost|[^/]+\.localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(url);
/** Why this install cannot send messages to phones and browsers, in words for whoever runs it. Nothing when it can. */
export function pushProblem(): string | undefined {
  const url = publicUrl();
  if (isSafe(url)) return undefined;
  return url ? "Messages on phones and in browsers need a page that is served over https. Give FrondSight a certificate, and let PUBLIC_URL begin with https://."
    : "Messages on phones and in browsers need PUBLIC_URL: the address people use, beginning with https://.";
}
/** What the page needs to switch messages on: `applicationServerKey` in the browser. It is no secret. */
export const pushKey = (): string => pushKeys().publicKey;
/** Where the services reach whoever runs this install. They take a mail address, or a page over https. */
const subject = () => { const email = supportEmail(), url = publicUrl(); return email ? `mailto:${email}` : url.startsWith("https://") ? url : "https://localhost"; };

const NOT_ONE = "This browser did not give a complete address for messages. Reload the page and switch them on again.";
/** What came out of a browser, checked. Throws words for the page. */
export function readPushAddress(given: unknown): Address {
  const { endpoint, keys } = Object(given) as { endpoint?: unknown; keys?: unknown }, { p256dh, auth } = Object(keys) as { p256dh?: unknown; auth?: unknown };
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100 || !goodKeys(p256dh, auth)) throw new Error(NOT_ONE);
  try { if (!readAddress(endpoint, MAKERS).port) return { endpoint, p256dh, auth }; } catch (error) {
    // A new browser with a service of its own is worth knowing about. The name of the service says nothing about anybody.
    const host = URL.parse(endpoint)?.hostname;
    if (host && error instanceof OutsideProblem && error.why === "other") {
      console.warn(`[frondsight] a browser has its messages carried by ${printable(host).slice(0, 100)}, which is not on the list in lib/push/send.ts.`);
      throw new Error("The messages of this browser are carried by a service that FrondSight does not know. Try another browser.");
    }
  }
  throw new Error(NOT_ONE);
}

export interface Words {
  title: string; body?: string; /** Where a tap leads: a path on this install. */ path: string;
  /** Messages with the same tag are one: the newer takes the place of the older, on the device and on the way there. */ tag?: string;
  /** Ring again when it takes the place of another. */ again?: boolean;
}
/** Firefox on a phone takes no more than this. */
const ROOM = 2_600;
const cut = (text: string, most: number) => { const letters = [...text.slice(0, 4 * most).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, " ").toWellFormed().trim()]; return letters.length > most ? `${letters.slice(0, most - 1).join("").trimEnd()}…` : letters.join(""); };
/** The text of a message, in the form that iPhones, Macs and Firefox show by themselves. Everywhere else public/sw.js shows it. */
export function pushText({ title, body = "", path, tag, again }: Words): string {
  const home = publicUrl() || "http://localhost:3000", to = URL.parse(path, home);
  // An address of somebody else would open under our name, and a very long one leaves no room for words.
  const navigate = to && to.origin === new URL(home).origin && to.href.length <= 1_000 ? to.href : `${home}/`;
  // Two long ones that begin alike are still two.
  const mark = tag && tag.length > 64 ? hmac(tag, "push topic") : tag;
  const write = (letters: number) => JSON.stringify({ web_push: 8030, notification: { title: cut(title, 100) || "FrondSight", body: cut(body, letters), navigate, tag: mark, icon: `${home}/icon-192.png`, ...(again ? { renotify: true } : {}) } });
  for (let letters = 300; ; letters -= 50) { const text = write(letters); if (letters <= 50 || Buffer.byteLength(text) <= ROOM) return text; }
}

export interface PushOptions {
  /** How long the service keeps it for a device that sleeps, in seconds. A day when nothing is said, four weeks at most. */ ttl?: number;
  /** "high" also wakes a phone that saves its battery. */ urgency?: "low" | "normal" | "high";
}
/** So young an address can be told that it is gone, and take a message a moment later. Google does that. */
const YOUNG = 10 * 60_000, MINUTE = 60_000;
/** Sends one message to one device, once. `since` is when the device was added. */
export async function sendPush(to: Address, words: Words, since: Date, { ttl = 86_400, urgency = "normal" }: PushOptions = {}): Promise<Outcome> {
  const who = maker(to.endpoint);
  try {
    const answer = await callOut(to.endpoint, {
      method: "POST", hosts: MAKERS, body: encryptPush(pushText(words), to.p256dh, to.auth), timeout: 10_000, most: 50_000,
      headers: {
        // Microsoft takes no message without time, and nobody keeps one for longer than four weeks.
        ttl: String(Math.min(2_419_200, Math.max(60, Math.round(ttl)))), urgency, "content-encoding": "aes128gcm", "content-type": "application/octet-stream", authorization: headerFor(to.endpoint, pushKeys(), subject()),
        // Everybody on the way can read this one, so it is a hash. 32 letters are the most there may be.
        ...(words.tag ? { topic: hmac(words.tag, "push topic").slice(0, 32) } : {}),
      },
    }), { status } = answer;
    if (answer.ok) return { state: "sent" };
    const said = printable(answer.text().slice(0, 300)) || printable(answer.headers.get("x-wns-error-description") ?? "");
    if (status === 404 || status === 410 || /BadWebPushToken|Unregistered/.test(said)) {
      return Date.now() - since.getTime() < YOUNG ? { state: "later", why: `The device is new, and ${who} does not know it yet.`, wait: MINUTE } : { state: "gone", why: "This device takes no messages any more." };
    }
    // Microsoft says 406 where the others say 429.
    if (status === 429 || status === 406 || status >= 500) return { state: "later", why: `${who} is busy (${status}).`, wait: Math.max(MINUTE, askedToWait(answer.headers) ?? 0) };
    // Something is wrong with what we send, and that is for whoever runs this install to see.
    console.warn(`[frondsight] ${who} turned a message to a device down: ${status} ${said}`);
    return { state: "refused", why: `${who} turned the message down (${status}).` };
  } catch (error) {
    if (!(error instanceof OutsideProblem)) throw error;
    const why = error.why === "silent" ? `${who} did not answer in time.` : `${who} could not be reached: ${error.message}`;
    return error.why === "other" || error.why === "address" || error.why === "private" ? { state: "refused", why } : { state: "later", why, wait: MINUTE };
  }
}
