import { country } from "./format.ts";
import { ZONES } from "./places/zones.ts";

/** What the tz database calls these today. Browsers go on naming them the old way, and nobody in Kyiv or Mumbai looks for that. */
const TODAY: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara", "America/Coral_Harbour": "America/Atikokan", "America/Godthab": "America/Nuuk", "Asia/Calcutta": "Asia/Kolkata", "Asia/Katmandu": "Asia/Kathmandu", "Asia/Rangoon": "Asia/Yangon", "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe", "Europe/Kiev": "Europe/Kyiv", "Pacific/Enderbury": "Pacific/Kanton", "Pacific/Ponape": "Pacific/Pohnpei", "Pacific/Truk": "Pacific/Chuuk",
};

/** Large cities whose clock bears the name of another one, and how people there write the name. Whoever is not in it finds the time zone by the country. */
export const CITIES: Record<string, string> = {
  "America/Los_Angeles": "San Francisco, San Jose, San Diego, Seattle, Portland, Las Vegas, Pacific Time", "America/Denver": "Salt Lake City, Mountain Time", "America/Chicago": "Austin, Dallas, Houston, San Antonio, Nashville, Minneapolis, New Orleans, Central Time",
  "America/New_York": "Boston, Philadelphia, Washington, Atlanta, Miami, Eastern Time", "America/Toronto": "Montreal, Montréal, Ottawa, Quebec", "America/Edmonton": "Calgary", "America/Sao_Paulo": "São Paulo, Rio de Janeiro, Brasília, Brasilia, Belo Horizonte", "America/Bogota": "Bogotá, Medellín, Medellin",
  "America/Mexico_City": "Ciudad de México, Guadalajara",
  "Europe/London": "Manchester, Birmingham, Edinburgh, Glasgow, Greenwich", "Europe/Berlin": "München, Munich, Hamburg, Köln, Cologne, Frankfurt", "Europe/Zurich": "Zürich, Genève, Geneva, Basel, Bern", "Europe/Vienna": "Wien, Graz", "Europe/Paris": "Lyon, Marseille, Toulouse", "Europe/Madrid": "Barcelona, Valencia, Sevilla",
  "Europe/Lisbon": "Lisboa, Porto", "Europe/Rome": "Roma, Milano, Milan, Torino, Turin", "Europe/Amsterdam": "Rotterdam, Den Haag, The Hague, Utrecht, Eindhoven", "Europe/Brussels": "Bruxelles, Brussel, Antwerpen, Antwerp, Gent, Ghent", "Europe/Stockholm": "Göteborg, Gothenburg, Malmö, Uppsala",
  "Europe/Copenhagen": "København, Aarhus", "Europe/Oslo": "Bergen, Trondheim", "Europe/Helsinki": "Tampere, Espoo", "Europe/Warsaw": "Warszawa, Kraków, Krakow, Wrocław, Wroclaw, Gdańsk, Gdansk", "Europe/Prague": "Praha, Brno", "Europe/Bucharest": "București, Cluj", "Europe/Athens": "Thessaloniki", "Europe/Istanbul": "Ankara, Izmir",
  "Europe/Kiev": "Lviv, Kharkiv, Odesa", "Europe/Moscow": "Saint Petersburg",
  "Asia/Calcutta": "Mumbai, Delhi, Bengaluru, Bangalore, Hyderabad, Chennai, Pune, Ahmedabad", "Asia/Shanghai": "Beijing, Shenzhen, Guangzhou, Hangzhou, Chengdu", "Asia/Tokyo": "Osaka, Kyoto", "Asia/Seoul": "Busan", "Asia/Saigon": "Hanoi, Da Nang", "Asia/Karachi": "Lahore, Islamabad", "Asia/Jakarta": "Bandung",
  "Asia/Manila": "Cebu", "Asia/Dubai": "Abu Dhabi", "Asia/Riyadh": "Jeddah", "Asia/Jerusalem": "Tel Aviv, Haifa", "Africa/Lagos": "Abuja", "Africa/Johannesburg": "Cape Town, Pretoria, Durban", "Africa/Nairobi": "Mombasa", "Australia/Sydney": "Canberra", "Australia/Brisbane": "Gold Coast", "Pacific/Auckland": "Wellington, Christchurch",
};

const said = (zone: string) => (TODAY[zone] ?? zone).replaceAll("_", " ");
/** Both names of a time zone that has two. */
const both = (zone: string) => [zone, TODAY[zone], ...Object.keys(TODAY).filter(old => TODAY[old] === zone)].filter(name => name !== undefined);

/**
 * The time zones that a browser knows, as somebody can choose one: by a city, by a large city near it, or by the country.
 * `chosen` is always among them, also when this browser does not know it. Of two names for the same clock only one is listed.
 */
export function zoneChoices(chosen: string, known: readonly string[]): { value: string; label: string; keywords: string[] }[] {
  const lands = new Map(Object.entries(ZONES).flatMap(([code, names]) => names.split(" ").map(name => [name, country(code)] as const))), listed = new Map<string, string>();
  for (const zone of [chosen, "UTC", ...known]) if (zone && !listed.has(said(zone))) listed.set(said(zone), zone);
  return [...listed].sort(([a], [b]) => (a < b ? -1 : 1)).map(([label, value]) => {
    const names = both(value);
    return { value, label, keywords: [...names, ...names.flatMap(name => CITIES[name]?.split(", ") ?? []), ...new Set(names.flatMap(name => lands.get(name) ?? []))] };
  });
}
