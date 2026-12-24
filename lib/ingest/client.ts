import { isIP } from "node:net";
import { isKnownBot } from "../bots/known.ts";
import { hosted, numberEnv } from "../core/env.ts";
import { PEER_HEADER, peersKnown } from "../core/peer.ts";
import { isCloudflare } from "./cloudflare.ts";

/** What can be read from a request without keeping any of it: device class, browser family and country. */

// "Cubot" is a phone maker, so "bot" has to end a word or be followed by what crawlers write after it.
const BOT = /(?<!cu)bot(?:\b|[^a-z])|bots\b|robot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|quora link|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|undici|go-http|java\/|phantom|puppeteer|playwright|selenium|gptbot|bytespider/i;
/** What an app on a phone sends with. Whoever reads a website with these runs no script, so what they send is meant for us. */
const APP = /^(okhttp|ktor-client|Dart)\b/i, APPLE = / CFNetwork\/[\d.]+ Darwin\/[\d.]+$/, OURS = /^FrondSight-App\//;

/** The rough look comes first, because it also finds what has no name on the list. Some name themselves only in a way that the list knows, such as Perplexity-User. */
export const isBot = (ua: string) => (ua.length < 20 && !APP.test(ua)) || BOT.test(ua) || isKnownBot(ua);

export function parseUa(ua: string, width?: number) {
  const app = APPLE.test(ua) ? "ios" : APP.exec(ua)?.[1].toLowerCase(); if (app) return { os: app === "ios" ? "iOS" : app === "okhttp" ? "Android" : "Other", browser: "App", device: "Mobile" };
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Other";
  const browser = OURS.test(ua) ? "App" : /EdgA?\/|EdgiOS/.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /FBAN|FBAV/.test(ua) ? "Facebook app" : /Instagram/.test(ua) ? "Instagram app"
    : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Other";
  const tablet = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) || (/Macintosh/.test(ua) && width !== undefined && width >= 600 && width <= 1100 && /Mobile/.test(ua));
  const device = tablet ? "Tablet" : /Mobi|iPhone|iPod|Android/.test(ua) ? "Mobile" : "Desktop";
  return { os, browser, device };
}

export function countryFromHeaders(headers: Headers): string | null {
  for (const name of ["x-vercel-ip-country", "cf-ipcountry", "cloudfront-viewer-country", "x-country-code", "x-geo-country"]) {
    const value = headers.get(name)?.trim().toUpperCase();
    if (value && /^[A-Z]{2}$/.test(value) && value !== "XX" && value !== "T1") return value;
  }
  return null;
}

/** "1.2.3.4:5678" and "[::1]:5678" are written by some proxies. */
const plainIp = (text: string | null | undefined) => { const ip = text?.trim().replace(/^\[([^\]]+)\](?::\d+)?$/, "$1").replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1") ?? ""; return isIP(ip) ? ip : null; };

const PRIVATE = /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80)/i;
export const isPrivate = (ip: string) => PRIVATE.test(ip.replace(/^::ffff:(?=\d)/i, ""));
let warned = false;

/** Visitors whose address was said by the server of a customer, which passes their visits on. See `lib/through/path.ts`. */
const behind = new WeakMap<Headers, string>();
/** Such a server says nothing but what `visitorBehind` keeps, so what is missing there tells nothing about the visitor. */
export const passedOn = (headers: Headers): boolean => behind.has(headers);
/** Stands for an address that nobody said. */
export const NOWHERE = "0.0.0.0";
/**
 * What is known of a visitor behind such a server: the name of the browser, whether it asks not to be recognised, and the address,
 * and nothing else that it sent along.
 * Without an address the visitor is somebody at an address that nobody has, so at least no country is made up for them.
 */
export function visitorBehind(headers: Headers, address: string | null | undefined): { headers: Headers; address: string | null } {
  const clean = new Headers(), ip = plainIp(address), known = ip && !isPrivate(ip) ? ip : null;
  for (const name of ["user-agent", "sec-gpc"]) { const said = headers.get(name); if (said) clean.set(name, said); }
  behind.set(clean, known ?? NOWHERE);
  return { headers: clean, address: known };
}

const named = (headers: Headers) => { const own = process.env.CLIENT_IP_HEADER?.trim() ?? ""; return /^[a-z0-9-]+$/i.test(own) ? plainIp(headers.get(own)) : null; };

/**
 * The visitor's address. CLIENT_IP_HEADER names a header that your proxy always overwrites. Cloudflare has such a header,
 * and it counts by itself when the request came from one of Cloudflare's own addresses. The programs that anybody can run
 * there come from the same addresses. They carry `cf-worker`, which they cannot take away.
 */
export function clientIp(headers: Headers): string {
  const told = behind.get(headers); if (told) return told;
  const own = named(headers); if (own) return own;
  const ip = throughProxies(headers);
  return (!headers.has("cf-worker") && isCloudflare(ip) && plainIp(headers.get("cf-connecting-ip"))) || ip;
}
/** The same for the limits that guard an account. A service stands behind Cloudflare only when CLIENT_IP_HEADER says so, so there nobody is believed because of where they come from. */
export const guardedIp = (headers: Headers): string => (hosted() ? named(headers) ?? throughProxies(headers) : clientIp(headers));

/** The end is what counts: every proxy adds what it saw behind whatever a visitor wrote, however long that is. */
const forwarded = (headers: Headers) => (headers.get("x-forwarded-for") || "").slice(-2_000).split(",").map(part => part.trim()).filter(Boolean);

/**
 * A visitor can write anything into X-Forwarded-For, so only the entries added by your own proxies count: TRUSTED_PROXY_HOPS
 * says how many you run, and 0 means that visitors connect straight to FrondSight. When it is not set, a connection from a
 * private address is taken for one proxy, and one from a public address for the visitor.
 */
function throughProxies(headers: Headers): string {
  const said = !!process.env.TRUSTED_PROXY_HOPS?.trim(), hops = Math.round(numberEnv("TRUSTED_PROXY_HOPS", 1, 0, 10));
  const peer = peersKnown() ? plainIp(headers.get(PEER_HEADER))?.replace(/^::ffff:(?=\d)/i, "") : null;
  const list = forwarded(headers);
  const ip = plainIp(list[Math.max(0, list.length - Math.max(1, hops))]) ?? plainIp(headers.get("x-real-ip")) ?? peer ?? NOWHERE;
  if (!peer || (said ? hops > 0 : PRIVATE.test(peer))) return ip;
  if (!warned && !said && !isCloudflare(peer) && ip.replace(/^::ffff:(?=\d)/i, "") !== peer) {
    warned = true;
    console.warn("[frondsight] Visitors seem to arrive through a proxy with a public address. Set TRUSTED_PROXY_HOPS=1 if that is so. Until then every visitor behind it counts as the same one.");
  }
  return peer;
}

/**
 * The first public address in X-Forwarded-For that is not Cloudflare's, and how many proxies that makes. For the settings
 * page only: the browser of the person who looks at it wrote nothing in there, so the list tells the truth.
 */
export function announced(headers: Headers): { ip: string; hops: number } | null {
  const list = forwarded(headers).map(plainIp), at = list.findIndex(ip => !!ip && !isPrivate(ip) && !isCloudflare(ip));
  return at < 0 ? null : { ip: list[at]!, hops: list.length - at };
}
