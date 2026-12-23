import { countryFromHeaders } from "../ingest/client.ts";
import { lookupFailed, openPlaces, placeHeaders } from "./file.ts";
import { cityName } from "./names.ts";
import { placeFromHeaders, placeFromRecord, type Place } from "./place.ts";
import { REGIONS } from "./regions.ts";
import { middleOf } from "./show.ts";

/** What is stored of a visit. `lat` and `lon` are the middle of a city of more than 100,000 people, and null everywhere else. */
export interface VisitPlace extends Place { lat: number | null; lon: number | null }
const NOWHERE: Place = { country: null, region: null, city: null };

function fromFile(ip: string): Place {
  try { return placeFromRecord(openPlaces()?.get(ip)?.record, REGIONS); }
  catch (error) { lookupFailed(error); return NOWHERE; }
}

/**
 * Where a visitor is, for the one who counts the visit. The country comes from the headers of a network in front, else from the
 * file. Region and city come from the network that PLACE_HEADERS names, else from the file, if that says the same country.
 * It waits for nothing and never throws: what is not known is null. The address is only looked up. It is neither kept nor logged.
 */
export function placeFor(headers: Headers, ip: string): VisitPlace {
  try {
    const network = placeHeaders(), said = network ? placeFromHeaders(name => headers.get(name), network, REGIONS) : NOWHERE, file = fromFile(ip);
    const country = said.country ?? countryFromHeaders(headers) ?? file.country, same = file.country === country;
    // A region of one and a city of the other could lie at two ends of a country.
    const region = said.region ?? (same && !said.city ? file.region : null), found = said.city ?? (same && file.region === region ? file.city : null), city = country && found && cityName(country, found, region);
    const middle = middleOf({ country, region, city });
    return { country, region, city, lat: middle?.lat ?? null, lon: middle?.lon ?? null };
  } catch { return { ...NOWHERE, lat: null, lon: null }; }
}
