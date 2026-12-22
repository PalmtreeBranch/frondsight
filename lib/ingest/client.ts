/** What can be read from a request without keeping any of it: device class, browser family and country. */

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|quora|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|undici|go-http|java\/|okhttp|phantom|puppeteer|playwright|selenium/i;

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

/** The address closest to our own proxy. TRUSTED_PROXY_HOPS says how many proxies you run in front of FrondSight. */
export function clientIp(headers: Headers): string {
  const list = (headers.get("x-forwarded-for") || "").split(",").map(part => part.trim()).filter(Boolean);
  const hops = Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS || 1));
  return list[Math.max(0, list.length - hops)] || headers.get("x-real-ip") || "0.0.0.0";
}
