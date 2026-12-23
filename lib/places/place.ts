import { cleanName } from "../ingest/privacy.ts";

/** What is kept of an address: a country code and two names in English, never finer than a city. */
export type Place = { country: string | null; region: string | null; city: string | null };
export type RegionTable = { names: Record<string, Record<string, string>>; spellings: Record<string, Record<string, string>> };

/** Names come from a file and from headers of others, so they pass what every text passes that a stranger sends. */
const clean = (text: string): string | null => (text.length <= 80 ? cleanName(text.replace(/[\p{C}\p{Z}\s]+/gu, " ")) : null);
const PLAIN: Record<string, string> = { ø: "o", ł: "l", đ: "d", ß: "ss", æ: "ae", œ: "oe", ı: "i", ð: "d", þ: "th", ħ: "h", ə: "a", ŋ: "n" };
/** A name for comparing, without accents, capitals and signs: "GÖTEBORG" and "Goteborg" are one, "Gothenburg" is another. */
export const fold = (name: string): string => name.toLowerCase().normalize("NFD").replace(/[\p{M}'’‘ʻʼ`´ʿʾ]/gu, "").replace(/[øłđßæœıðþħəŋ]/g, letter => PLAIN[letter]).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** DB-IP adds the district in brackets, "Berlin (Mitte)", which says more about a visitor than anybody needs to know. */
const city = (name: unknown) => typeof name === "string" ? clean(name.split(/[([]/)[0]) : null;
/** XX is Cloudflare's and ZZ is DB-IP's "nowhere", T1 is Tor. */
const country = (code: unknown) => typeof code === "string" && /^[A-Z]{2}$/.test(code) && !["XX", "ZZ", "T1"].includes(code) ? code : null;
/** Text from outside is looked up here, and "constructor" must not find what every object has. */
const own = (list: Record<string, string> | undefined, key: string): string | undefined => list && Object.hasOwn(list, key) ? list[key] : undefined;
/** The code decides when there is one. Without one, the spellings of the same region become one name. */
function region(table: RegionTable, of: string, code: unknown, name: unknown): string | null {
  const known = typeof code === "string" ? own(table.names[of], code.toUpperCase()) : undefined;
  if (known) return known;
  if (typeof name === "string" && name) return own(table.spellings[of], name) ?? clean(name);
  return typeof code === "string" && /^[A-Z0-9]{1,3}$/i.test(code) ? code.toUpperCase() : null;
}

/** For a record of DB-IP Lite (names only) as well as GeoLite2 (codes too). The first region is the largest: England, not Devon. */
export function placeFromRecord(record: any, table: RegionTable): Place {
  const of = country(record?.country?.iso_code), first = record?.subdivisions?.[0];
  return of ? { country: of, region: region(table, of, first?.iso_code, first?.names?.en), city: city(record.city?.names?.en) } : { country: null, region: null, city: null };
}

/** Country, code of the region, its name, city. Only for the host that the operator named: from anybody else these are free text. */
const HEADERS = {
  vercel: ["x-vercel-ip-country", "x-vercel-ip-country-region", "", "x-vercel-ip-city"],
  cloudflare: ["cf-ipcountry", "cf-region-code", "cf-region", "cf-ipcity"],
  cloudfront: ["cloudfront-viewer-country", "cloudfront-viewer-country-region", "cloudfront-viewer-country-region-name", "cloudfront-viewer-city"],
  bunny: ["cdn-requestcountrycode", "cdn-requeststatecode", "", ""],
};
export type PlaceHost = keyof typeof HEADERS;
/** For the setting. Check it at the start: a host that is not here would break every lookup. */
export const isPlaceHost = (name: string): name is PlaceHost => Object.hasOwn(HEADERS, name);
/** Cloudflare sends UTF-8, which Node reads as latin1. Vercel and CloudFront write %C3%B6. */
function decode(value: string | null): string | null {
  if (!value) return null;
  const bytes = /^[\x00-\xff]*$/.test(value) ? Buffer.from(value, "latin1").toString("utf8") : value, text = bytes.includes("\ufffd") ? value : bytes;
  try { return decodeURIComponent(text); } catch { return text; }
}
export function placeFromHeaders(get: (name: string) => string | null, host: PlaceHost, table: RegionTable): Place {
  const [inCountry, regionCode, regionName, town] = HEADERS[host].map(name => name ? decode(get(name)) : null), of = country(inCountry);
  return of ? { country: of, region: region(table, of, regionCode, regionName), city: city(town) } : { country: null, region: null, city: null };
}
