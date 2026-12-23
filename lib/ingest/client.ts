import { isIP } from "node:net";
import { hosted, numberEnv } from "../core/env.ts";
import { PEER_HEADER, peersKnown } from "../core/peer.ts";
import { isCloudflare } from "./cloudflare.ts";

/** What can be read from a request without keeping any of it: device class, browser family and country. */

// "Cubot" is a phone maker, so "bot" has to end a word or be followed by what crawlers write after it.
const BOT = /(?<!cu)bot(?:\b|[^a-z])|bots\b|robot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|quora link|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|undici|go-http|java\/|okhttp|phantom|puppeteer|playwright|selenium|gptbot|bytespider/i;

export const isBot = (ua: string) => !ua || ua.length < 20 || BOT.test(ua);

export function parseUa(ua: string, width?: number) {
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Other";
  const browser = /EdgA?\/|EdgiOS/.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /FBAN|FBAV/.test(ua) ? "Facebook app" : /Instagram/.test(ua) ? "Instagram app"
    : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Other";
  const tablet = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) || (/Macintosh/.test(ua) && width !== undefined && width >= 600 && width <= 1100 && /Mobile/.test(ua));
  const device = tablet ? "Tablet" : /Mobi|iPhone|iPod|Android/.test(ua) ? "Mobile" : "Desktop";
  return { os, browser, device };
}

let zones: Map<string, string> | undefined;
/** Time zone to country, from the runtime's own region data. Zones shared by several countries stay unknown. */
export function countryFromZone(zone: string | undefined): string | null {
  if (!zone) return null;
  if (!zones) {
    zones = new Map();
    const seen = new Map<string, number>();
    const A = 65;
    for (let i = 0; i < 26; i++) for (let j = 0; j < 26; j++) {
      const code = String.fromCharCode(A + i, A + j);
      let list: string[] | undefined;
      try {
        const locale = new Intl.Locale(`und-${code}`) as Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] };
        list = locale.getTimeZones?.() ?? locale.timeZones;
      } catch { continue; }
      for (const name of list ?? []) { zones.set(name, code); seen.set(name, (seen.get(name) ?? 0) + 1); }
    }
    for (const [name, count] of seen) if (count > 1) zones.delete(name);
    for (const [name, code] of Object.entries({ "Europe/Stockholm": "SE", "Europe/Oslo": "NO", "Europe/Copenhagen": "DK", "Europe/Helsinki": "FI", "Europe/London": "GB", "Europe/Berlin": "DE", "Europe/Paris": "FR", "Europe/Madrid": "ES", "Europe/Rome": "IT", "Europe/Amsterdam": "NL", "Asia/Kolkata": "IN", "Asia/Calcutta": "IN" })) zones.set(name, code);
  }
  return zones.get(zone) ?? null;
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

const named = (headers: Headers) => { const own = process.env.CLIENT_IP_HEADER?.trim() ?? ""; return /^[a-z0-9-]+$/i.test(own) ? plainIp(headers.get(own)) : null; };

/**
 * The visitor's address. CLIENT_IP_HEADER names a header that your proxy always overwrites. Cloudflare has such a header,
 * and it counts by itself when the request came from one of Cloudflare's own addresses. The programs that anybody can run
 * there come from the same addresses. They carry `cf-worker`, which they cannot take away.
 */
export function clientIp(headers: Headers): string {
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
  const ip = plainIp(list[Math.max(0, list.length - Math.max(1, hops))]) ?? plainIp(headers.get("x-real-ip")) ?? peer ?? "0.0.0.0";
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
