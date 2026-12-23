import { country as countryName } from "../format.ts";
import { COUNTRIES, LARGE } from "./large.ts";
import { fold } from "./place.ts";

/**
 * What may be said of where one visitor was. A small town and a time can be one person, so a town, and a region too, is only
 * named when more than 100,000 people live there. Whatever shows, sends or gives out single visits asks here: lists, pages,
 * files, reports, messages, raw rows and dots on a map. What is not in the list counts as small. Totals may show every place.
 *
 * Only for the server: the list has 165 kB.
 */
export interface Whereabouts { country?: string | null; region?: string | null; city?: string | null }
/** `lat` and `lon` are the middle of what is named, in tenths of a degree: the same for everybody from there. */
export interface Shown { country: string | null; region?: string; city?: string; lat?: number; lon?: number }

type Point = { lat: number; lon: number };
let large: Map<string, { at: Point; cities: Map<string, Point> }> | undefined;
const point = (lat: unknown, lon: unknown): Point => ({ lat: Number(lat) / 10, lon: Number(lon) / 10 });
/** A region of more than 100,000 people with its large cities, or nothing. Some countries have no regions, and stand there with an empty name. */
function regionAt(country: string, region: string | null | undefined) {
  if (!large) {
    large = new Map();
    for (const [code, regions] of Object.entries(LARGE)) for (const [name, [lat, lon, ...rest]] of Object.entries(regions)) {
      const cities = new Map<string, Point>();
      for (let i = 0; i < rest.length; i += 3) for (const spelling of String(rest[i]).split("|")) cities.set(spelling, point(rest[i + 1], rest[i + 2]));
      large.set(`${code}|${fold(name)}`, { at: point(lat, lon), cities });
    }
  }
  return large.get(`${country}|${fold(region ?? "")}`);
}

/** The middle of a city of more than 100,000 people, and null for every other one. The only point that is stored with a visit. */
export const middleOf = ({ country, region, city }: Whereabouts): Point | null => (country && city && regionAt(country, region)?.cities.get(fold(city))) || null;

/** What may be named of a single visit, and where its dot stands: the city, else the region, else the country. */
export function placeOf({ country, region, city }: Whereabouts): Shown {
  if (!country) return { country: null };
  const town = middleOf({ country, region, city }), around = regionAt(country, region);
  if (town) return { country, ...(region ? { region } : {}), city: city!, ...town };
  if (region && around) return { country, region, ...around.at };
  return { country, ...(Object.hasOwn(COUNTRIES, country) ? { lat: COUNTRIES[country][0] / 10, lon: COUNTRIES[country][1] / 10 } : {}) };
}

/**
 * Whether all that is given may be named of a single visit. Where single visits are listed, a filter that leads to a place of
 * which this is false is refused with `TOO_FEW`. In a list that is shared, such a place belongs to "Others".
 */
export function mayName(place: Whereabouts): boolean {
  const shown = placeOf(place);
  return (!place.city || !!shown.city) && (!place.region || !!shown.region);
}

/** "Göteborg, Västra Götaland, Sweden". What is called like the part before it is left out: "Stockholm, Sweden". */
export function placeName({ country, region, city }: Whereabouts): string {
  if (!country) return "Unknown";
  const parts = [city, region, countryName(country)].filter(part => !!part) as string[];
  return parts.filter((part, i) => !i || fold(part) !== fold(parts[i - 1])).join(", ");
}

export const TOO_FEW = "Too few people live there to show visits one by one.";
/** Below every list with regions or cities. */
export const ESTIMATED = "Estimated from the visitor's network";
/** For the "?" beside it. */
export const HOW_SURE = "A place is worked out from the network that somebody uses. The country is almost always right, the region about seven times out of ten. On a phone, about two of three cities are wrong, because many people share the address of a distant exchange.";
