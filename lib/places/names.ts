import { country as nameOf } from "../format.ts";
import { LARGE } from "./large.ts";
import { fold, regionCalled } from "./place.ts";
import { REGIONS } from "./regions.ts";
import { CITIES, OTHERS } from "./spellings.ts";
import { ZONES } from "./zones.ts";

/** Names of countries, regions and cities for lists and filters, and the country of a time zone. */
let zones: Map<string, string> | undefined, all: { code: string; name: string }[] | undefined, written: Map<string, string> | undefined;

/** The country of a time zone as browsers name it, also by an old name such as Asia/Calcutta. Null for UTC and the like. */
export function countryOfZone(zone: string | null | undefined): string | null {
  zones ??= new Map(Object.entries(ZONES).flatMap(([code, names]) => names.split(" ").map(name => [name, code] as const)));
  return (zone && zones.get(zone)) || null;
}

/** Every country that somebody can live in, by its English name. Kosovo has no time zone of its own, but it is in the files of places. */
export const countries = (): readonly { code: string; name: string }[] => all ??= [...Object.keys(ZONES).filter(code => code !== "AQ"), "XK"].map(code => ({ code, name: nameOf(code) })).sort((a, b) => a.name.localeCompare(b.name, "en"));

/** What people write, beside the name that the runtime knows. */
const ALSO: Record<string, string> = {
  usa: "US", "united states of america": "US", uk: "GB", "great britain": "GB", holland: "NL", "czech republic": "CZ", turkey: "TR", "ivory coast": "CI", burma: "MM", macedonia: "MK", swaziland: "SZ", uae: "AE",
  "hong kong": "HK", macao: "MO", macau: "MO", palestine: "PS", vatican: "VA", "east timor": "TL", "cabo verde": "CV", "democratic republic of the congo": "CD", "republic of the congo": "CG",
};
/** The code of a country from what somebody typed: "se", "Sweden", "Czech Republic". Null when it is none. */
export function countryCode(text: string): string | null {
  const wanted = fold(text);
  return countries().find(({ code, name }) => code.toLowerCase() === wanted || fold(name) === wanted)?.code ?? (Object.hasOwn(ALSO, wanted) ? ALSO[wanted] : null);
}

const own = <T>(list: Record<string, T>, key: string): T | undefined => (Object.hasOwn(list, key) ? list[key] : undefined);
/** The names of a country's regions as visits hold them, for a list to choose from. The file of places can know a few more. */
export const regionsOf = (country: string): string[] => [...new Set([...Object.values(own(REGIONS.names, country) ?? {}), ...Object.values(own(REGIONS.spellings, country) ?? {}), ...Object.keys(own(LARGE, country) ?? {}).filter(Boolean)])].sort((a, b) => a.localeCompare(b, "en"));

/** A region from what somebody typed, as visits hold it: "AB", "SE-AB" and "stockholm" are all "Stockholm". Null when nobody knows it. */
export function regionName(country: string, text: string): string | null {
  const code = text.trim().toUpperCase().replace(`${country}-`, ""), wanted = fold(text);
  return own(own(REGIONS.names, country) ?? {}, code) ?? regionCalled(REGIONS, country, text) ?? regionsOf(country).find(name => fold(name) === wanted) ?? null;
}

/**
 * A city as visits hold it. DB-IP writes some in several ways, "Malmo" and "Malmö", and has some under two names, "Cheonan-si" and
 * "Cheonan". Each would be a row of its own in a list. Another name is only known in its region, because names repeat.
 */
export function cityName(country: string, name: string, region?: string | null): string {
  written ??= new Map(Object.entries(CITIES).flatMap(([code, names]) => names.split("|").map(city => [`${code}|${fold(city)}`, city] as const)));
  const plain = fold(name);
  return own(own(OTHERS, `${country}|${region ?? ""}`) ?? {}, plain) ?? written.get(`${country}|${plain}`) ?? name;
}
