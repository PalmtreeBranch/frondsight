/**
 * Makes the lists in lib/places: large.ts, which cities and regions have more than 100,000 people and where they lie;
 * spellings.ts, the cities that DB-IP writes in several ways or has under two names; zones.ts, the country of every time zone; and regions.ts, the
 * names of regions, when their table is in the folder.
 *
 *   node scripts/make-places.mjs <folder> [--missing]
 *
 * What is not in the folder yet is fetched into it, about 250 MB the first time. Behind a proxy Node wants NODE_USE_ENV_PROXY=1.
 * - Natural Earth (public domain): cities, with the middle of every region.
 * - Wikidata (CC0): how many people live in a city or a region, by the newest count.
 * - The tz database (public domain): time zones and countries.
 * - DB-IP City Lite of this month (CC BY 4.0, https://db-ip.com): how it writes the names, because those are what visits hold.
 * - regions.json, the table of names and codes that regions.ts was made from. Without it, regions.ts stays as it is.
 *
 * A city counts by the people of the place that has its name, often with the land that belongs to it. What nobody has counted
 * is left out, and so is what the file of places does not know: `lib/places/show.ts` takes that for small. --missing names them.
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { MIDDLES } from "../components/map/world.ts";
import { openMmdb } from "../lib/places/mmdb.ts";
import { fold, placeFromRecord } from "../lib/places/place.ts";

const folder = process.argv[2], LARGE = 100_000;
if (!folder) { console.error("Say where the files are, or shall be: node scripts/make-places.mjs <folder>"); process.exit(1); }
mkdirSync(folder, { recursive: true });
const tenth = number => Math.round(number * 10) || 0, write = (name, text) => writeFileSync(new URL(`../lib/places/${name}`, import.meta.url), text);

async function get(name, address, { body, unpack } = {}) {
  const path = join(folder, name);
  if (!existsSync(path)) {
    const answer = await fetch(address, { method: body ? "POST" : "GET", body, headers: { "user-agent": "make-places", ...(body ? { accept: "text/csv" } : {}) } });
    if (!answer.ok) throw new Error(`${address} answered ${answer.status}. ${body ? (await answer.text()).slice(0, 300) : ""}`);
    await pipeline(Readable.fromWeb(answer.body), ...(unpack ? [createGunzip()] : []), createWriteStream(`${path}.part`));
    renameSync(`${path}.part`, path);
    console.log(`Fetched ${name}.`);
  }
  return path;
}
const text = async (...from) => readFileSync(await get(...from), "utf8"), earth = async name => JSON.parse(await text(`${name}.geojson`, `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/${name}.geojson`)).features.map(feature => feature.properties);
/** The rows of an answer in CSV, by the names of its columns. */
async function ask(name, question) {
  const [head, ...rows] = (await text(name, "https://query.wikidata.org/sparql", { body: new URLSearchParams({ query: question }) })).trim().split(/\r?\n/).map(line => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain));
  return rows.map(row => Object.fromEntries(head.map((column, i) => [column, row[i]])));
}
const idOf = address => address.split("/").at(-1), pointOf = point => /^Point\((\S+) (\S+)\)$/.exec(point ?? "")?.slice(1).map(Number).reverse();
/** The newest count of people for each thing, among those that Wikidata itself holds for the best. A smaller one wins on the same day. */
function people(rows, all = new Map()) {
  for (const { item, people, at, point, code, name, gone } of rows) {
    const id = idOf(item), before = all.get(id), count = Number(people);
    if (count > 0 && (!before || at > before.at || (at === before.at && count < before.count))) all.set(id, { count, at, where: pointOf(point), code, name, gone });
  }
  return all;
}

// ------------------------------------------------------------------ Every city as DB-IP writes it, with the middle of its points
const now = new Date().toISOString().slice(0, 7), db = `dbip-city-lite-${now}.mmdb`, given = join(folder, "regions.json");
if (existsSync(given)) {
  const table = JSON.parse(readFileSync(given, "utf8")), lines = list => Object.entries(list).map(([country, names]) => `    ${country}: ${JSON.stringify(names)},`).join("\n");
  write("regions.ts", `import type { RegionTable } from "./place.ts";

/**
 * The names of regions, made by scripts/make-places.mjs. Do not change it by hand. The spellings come from DB-IP City Lite
 * (https://db-ip.com, CC BY 4.0), the codes from the npm package iso-3166 (MIT), the first level and the English names from
 * CLDR (Unicode License v3), and some were corrected by hand. NOTICE.txt holds these licences.
 */
export const REGIONS: RegionTable = {
  // Country, code of the region, its name.
  names: {
${lines(table.names)}
  },
  // Country, a name as others write it, the name that is used here.
  spellings: {
${lines(table.spellings)}
  },
};
`);
}
const { REGIONS } = await import("../lib/places/regions.ts");
const cities = new Map(), regions = new Map(), nearby = new Map();
for (const record of openMmdb(await get(db, `https://download.db-ip.com/free/${db}.gz`, { unpack: true }), Infinity).all()) {
  const { country, region, city } = placeFromRecord(record, REGIONS);
  if (!country) continue;
  if (region) regions.set(`${country}|${region}`, { country, region });
  if (!city) continue;
  const key = `${country}|${region ?? ""}|${city}`;
  if (!cities.has(key)) cities.set(key, { country, region: region ?? "", city, lats: [], lons: [] });
  cities.get(key).lats.push(record.location.latitude); cities.get(key).lons.push(record.location.longitude);
}
const half = list => list.sort((a, b) => a - b)[list.length >> 1];
/** Some names have an ending that says what they are, "Jambi City" or "Fukui-shi", and these are written in a way of their own. */
const ODD = { "almere stad": "almere", culaba: "cuiaba", "hitachi naka": "hitachinaka", "ichikawa minami": "ichikawa", macelo: "maceio", "port montt": "puerto montt", "rishon leziyyon": "rishon lezion", "wah cantt": "wah cantonment" };
const bare = name => ODD[name] ?? name.replace(/ (city|shi|si)$/, "").replace(/^saint /, "st ");
for (const city of cities.values()) { city.where = [half(city.lats), half(city.lons)]; const name = bare(fold(city.city)); nearby.set(name, [...(nearby.get(name) ?? []), city]); }

// ------------------------------------------------------------------ Large cities
const RADIAN = Math.PI / 180, away = ([a, b], [c, d]) => 12_742 * Math.asin(Math.sqrt(Math.sin((c - a) * RADIAN / 2) ** 2 + Math.cos(a * RADIAN) * Math.cos(c * RADIAN) * Math.sin((d - b) * RADIAN / 2) ** 2));
const places = (await earth("ne_10m_populated_places")).filter(place => /^Q\d+$/.test(place.WIKIDATAID ?? "")), PEOPLE = "?item p:P1082 ?said . ?said a wikibase:BestRank ; ps:P1082 ?people . OPTIONAL { ?said pq:P585 ?at }", COUNT = `${PEOPLE} ?item wdt:P625 ?point .`;
const known = people(await ask("wikidata-cities.csv", `SELECT DISTINCT ?item ?people ?at ?point WHERE { VALUES ?item { ${[...new Set(places.map(place => `wd:${place.WIKIDATAID}`))].join(" ")} } ${COUNT} }`));
// Without what has an end: Wikidata also knows how many lived in the old Carthage.
people(await ask("wikidata-large-cities.csv", `SELECT DISTINCT ?item ?people ?at ?point WHERE { ${COUNT.replace("?people .", `?people . hint:Prior hint:rangeSafe true . FILTER(?people > ${LARGE})`)} ?item wdt:P31/wdt:P279* wd:Q515 . FILTER NOT EXISTS { ?item wdt:P576 ?gone } }`), known);
// Where Wikidata has no count, the smaller one of Natural Earth's two numbers holds: without the towns around.
for (const place of places) if (!known.has(place.WIKIDATAID)) known.set(place.WIKIDATAID, { count: place.POP_MIN, where: [place.LATITUDE, place.LONGITUDE] });
for (const [id, { count }] of known) if (!(count > LARGE)) known.delete(id);
const SPOKEN = ["NAME", "NAMEASCII", "NAMEALT", "LS_NAME", "NAME_EN", "NAME_DE", "NAME_ES", "NAME_FR", "NAME_PT", "NAME_IT", "NAME_NL", "NAME_SV", "NAME_PL", "NAME_HU", "NAME_TR", "NAME_ID", "NAME_VI"];
/** What a place is called in English, what others are likely to send, and every other name. The labels as they are written. */
const first = new Map(), usual = new Map(), called = new Map(), home = new Map(), labels = new Set(), call = (list, id, name) => { const plain = fold(name); if (plain) list.set(id, (list.get(id) ?? new Set()).add(plain)); };
for (const place of places) for (const key of SPOKEN) for (const name of (place[key] ?? "").split(/[|,;/]/)) { call(called, place.WIKIDATAID, name); if (/^NAME(ASCII|_EN)?$/.test(key)) call(usual, place.WIKIDATAID, name); }
const ids = [...known.keys()];
for (let i = 0; i < ids.length; i += 1_500) for (const { item, name, also, country } of await ask(`wikidata-names-${i / 1_500}.csv`, `SELECT DISTINCT ?item ?name ?also ?country WHERE { VALUES ?item { ${ids.slice(i, i + 1_500).map(id => `wd:${id}`).join(" ")} } { ?item rdfs:label ?name . FILTER(LANG(?name) IN ("en", "mul")) } UNION { ?item skos:altLabel ?also . FILTER(LANG(?also) IN ("en", "mul")) } UNION { ?item wdt:P17/wdt:P297 ?country } }`)) {
  if (country) home.set(idOf(item), (home.get(idOf(item)) ?? new Set()).add(country));
  if (also) call(called, idOf(item), also);
  if (name) { labels.add(name); for (const list of [first, usual, called]) call(list, idOf(item), name); }
}

/**
 * So many kilometres apart, two towns of one name are one. The point of a very large city can lie farther from where most of it
 * is. Any other name than the English one only counts for the very same spot: it can belong to a village nearby, and Natural
 * Earth also gives a city the names of what has grown together with it, such as Dongguan beside Guangzhou.
 */
const near = (id, name) => (!(first.get(id) ?? usual.get(id))?.has(name) ? 4 : known.get(id).count > 1_000_000 ? 75 : 30), large = new Map(), found = new Set();
for (const [id, { where, count }] of known) {
  // The names in every language find it. Those that others are likely to send are kept beside the one that DB-IP writes.
  let same = [...new Set([...(called.get(id) ?? [])].flatMap(name => (nearby.get(bare(name)) ?? []).filter(city => away(where, city.where) <= near(id, name))))];
  // Nogales in Sonora is large, the one across the border in Arizona is not. A place such as Hong Kong has a code that its country lacks.
  if (same.some(city => home.get(id)?.has(city.country))) same = same.filter(city => home.get(id).has(city.country));
  for (const city of same) {
    const key = `${city.country}|${city.region}`, list = large.get(key) ?? new Map();
    large.set(key, list.set(id, { count, where, names: (list.get(id)?.names ?? new Set()).add(fold(city.city)) }));
    found.add(id);
  }
}
for (const [key, list] of large) {
  // A city and the municipality around it are one.
  for (const [id, city] of list) for (const [other, { count, names }] of list) if (other !== id && list.has(id) && (count < city.count || (count === city.count && other > id)) && [...names].some(name => city.names.has(name))) { for (const name of names) city.names.add(name); for (const name of usual.get(other) ?? []) call(usual, id, name); list.delete(other); }
  for (const [id, city] of list) for (const name of usual.get(id) ?? []) {
    // A name that a town farther away has as well stays with that town.
    const [country, region] = key.split("|");
    if (/^[\p{Script=Latin}\p{N} ]+$/u.test(name) && ![...list.values()].some(other => other.names.has(name)) && !(nearby.get(bare(name)) ?? []).some(other => other.country === country && other.region === region && away(city.where, other.where) > near(id, name))) city.names.add(name);
  }
}

// ------------------------------------------------------------------ One name for each city
// DB-IP writes some in several ways, "Malmo" and "Malmö", and has some under two names, "Cheonan-si" and "Cheonan". Each would be a
// row of its own in a list. What was chosen once stays, because visits hold it.
const before = { CITIES: {}, OTHERS: {}, ...await import("../lib/places/spellings.ts").catch(() => ({})) }, kept = (list, name) => Object.values(list ?? {}).includes(name);
const ways = new Map(), chosen = new Map(), others = new Map(), signs = (name, which) => name.normalize("NFD").match(which)?.length ?? 0;
for (const { country, region, city, lats, where } of cities.values()) {
  const area = `${country}|${region}`, plain = fold(city), key = `${area}|${plain}`, way = ways.get(key) ?? { country, area, plain, where, names: [], count: 0 };
  ways.set(key, way); way.names.push([city, lats.length]); way.count += lats.length;
}
// Of several spellings, the one that Wikidata has in English is used, else the one that people there write: with accents, but
// without the lines that only stand for sounds of another alphabet.
for (const { country, names } of ways.values()) if (names.length > 1) {
  const old = before.CITIES[country]?.split("|") ?? [], lines = name => (country === "LV" ? 0 : signs(name, /[\u0304\u0323\u0331]/g)), accents = name => signs(name, /[\p{M}øłđßæœıðþ]/giu);
  names.sort(([a, m], [b, n]) => old.includes(b) - old.includes(a) || labels.has(b) - labels.has(a) || lines(a) - lines(b) || accents(b) - accents(a) || n - m);
  chosen.set(country, (chosen.get(country) ?? new Set()).add(names[0][0]));
}
// Large cities with two names were found above, by where they lie. Of the others, those that only differ in what Korea and Japan add
// to a name, or by "Saint" and "St.". An American township is another place than the town. The English name of Wikidata is used,
// unless the file nearly always says another: "Gurugram" 251 times and "Gurgaon" four times.
const one = [], stem = ({ country, plain }) => (/^(KR|JP)$/.test(country) ? plain.replace(/ (si|shi|gun|gu|ku|city)$/, "") : plain).replace(/^saint /, "st ");
for (const [area, list] of large) for (const [id, { names }] of list) one.push([id, [...names].flatMap(name => ways.get(`${area}|${name}`) ?? [])]);
const done = new Set(one.flatMap(([, list]) => list));
for (const list of Map.groupBy([...ways.values()].filter(way => !done.has(way)), way => `${way.area}|${stem(way)}`).values()) { list.sort((a, b) => b.count - a.count); one.push([null, list.filter(way => away(way.where, list[0].where) < 15)]); }
for (const [id, list] of one) if (list.length > 1) {
  const [{ area }] = list, most = Math.max(...list.map(way => way.count)), usualName = way => (way.count * 10 > most && first.get(id)?.has(way.plain)) || false;
  list.sort((a, b) => kept(before.OTHERS[area], b.names[0][0]) - kept(before.OTHERS[area], a.names[0][0]) || usualName(b) - usualName(a) || b.count - a.count || (a.plain < b.plain ? -1 : 1));
  for (const { plain } of list.slice(1)) others.set(area, { ...others.get(area), [plain]: list[0].names[0][0] });
}
const inOrder = entries => [...entries].sort(([a], [b]) => (a < b ? -1 : 1));
write("spellings.ts", `/**
 * Made by scripts/make-places.mjs from the names in DB-IP City Lite (https://db-ip.com, CC BY 4.0). Do not change it by hand.
 */

/** Cities that DB-IP writes in several ways, each in the one that is used here. */
export const CITIES: Record<string, string> = {
${inOrder(chosen).map(([country, names]) => `  ${country}: ${JSON.stringify([...names].sort().join("|"))},`).join("\n")}
};

/** Cities that it has under two names, by country and region: the other name as \`fold()\` writes it, and the one that is used here. */
export const OTHERS: Record<string, Record<string, string>> = {
${inOrder(others).map(([area, names]) => `  ${JSON.stringify(area)}: { ${inOrder(Object.entries(names)).map(([plain, name]) => `${JSON.stringify(plain)}: ${JSON.stringify(name)}`).join(", ")} },`).join("\n")}
};
`);

// ------------------------------------------------------------------ Large regions
const counted = [...people(await ask("wikidata-regions.csv", `SELECT DISTINCT ?item ?code ?name ?people ?at ?point ?gone WHERE { ?item wdt:P300 ?code . ${PEOPLE} OPTIONAL { ?item wdt:P625 ?point } OPTIONAL { ?item wdt:P576 ?gone } OPTIONAL { ?item rdfs:label ?name . FILTER(LANG(?name) = "en") } }`)).values()];
// What was joined with its neighbour keeps its people. When two have the same code or name, the one that is still there counts.
const byCode = new Map(), byName = new Map(), short = name => fold(name).replace(/ (county|district|province|region)$/, "");
for (const region of counted.sort((a, b) => (a.gone ? 0 : 1) - (b.gone ? 0 : 1))) { byCode.set(region.code, region); if (region.name) byName.set(`${region.code.slice(0, 2)}|${short(region.name)}`, region); }
// Iran and Morocco have numbered their regions anew since Natural Earth wrote them down.
const drawn = new Map((await earth("ne_10m_admin_1_states_provinces")).filter(region => !/^(IR|MA)-/.test(region.iso_3166_2 ?? "")).map(region => [region.iso_3166_2, [region.latitude, region.longitude]]));
for (const [country, names] of Object.entries(REGIONS.names)) for (const [code, region] of Object.entries(names)) regions.set(`${country}|${region}`, { country, region, code: `${country}-${code}` });
const rows = new Map(), numbers = where => where.map(tenth);
for (const [key, { country, region, code }] of regions) {
  const inside = [...(large.get(key)?.values() ?? [])].sort((a, b) => b.count - a.count), said = byCode.get(code) ?? byName.get(`${country}|${short(region)}`), middle = drawn.get(code) ?? drawn.get(said?.code) ?? said?.where ?? inside[0]?.where;
  // Wikidata gives Portugal's districts the people of their chief towns. All of them had more in the census of 2021.
  if (!middle || (!inside.length && !(said?.count > LARGE) && !(country === "PT" && code))) continue;
  rows.set(country, [...(rows.get(country) ?? []), [region, [...numbers(middle), ...inside.flatMap(city => [[...city.names].join("|"), ...numbers(city.where)])]]]);
}
// Some places have no regions, such as Singapore.
for (const [key, list] of large) if (key.endsWith("|")) { const country = key.slice(0, -1), inside = [...list.values()]; rows.set(country, [["", [...numbers(inside[0].where), ...inside.flatMap(city => [[...city.names].join("|"), ...numbers(city.where)])]], ...(rows.get(country) ?? [])]); }
write("large.ts", `/**
 * Made by scripts/make-places.mjs from Natural Earth (public domain) and Wikidata (CC0), with the names compared to those of
 * DB-IP City Lite (https://db-ip.com, CC BY 4.0). Do not change it by hand.
 */

/**
 * Country, then region, then its middle and the cities in it: only regions and cities of more than 100,000 people. A city has
 * every name that it may arrive with, written as \`fold()\` writes it, and its middle. All as latitude and longitude in tenths
 * of a degree. A country without regions has one without a name.
 */
export const LARGE: Record<string, Record<string, (number | string)[]>> = {
${inOrder(rows).map(([country, list]) => `  ${country}: { ${inOrder(list).map(([region, row]) => `${JSON.stringify(region)}: ${JSON.stringify(row)}`).join(", ")} },`).join("\n")}
};

/** A point inside of each country, the same as on the map. */
export const COUNTRIES: Record<string, [lat: number, lon: number]> = {
${inOrder(Object.entries(MIDDLES)).map(([code, [lon, lat]]) => `  ${code}: [${lat}, ${lon}],`).join("\n")}
};
`);

// ------------------------------------------------------------------ Time zones
const TZ = "https://raw.githubusercontent.com/eggert/tz/main/", zones = new Map(), lines = async name => (await text(name, TZ + name)).split("\n").filter(line => line && !line.startsWith("#")).map(line => line.split(/\s+/));
for (const [country, , zone] of await lines("zone.tab")) zones.set(zone, country);
// Browsers go on using old names. What an old name stands for may be an old name too.
const links = (await lines("backward")).filter(([kind]) => kind === "Link");
for (let more = true; more;) { more = false; for (const [, to, name] of links) if (!zones.has(name) && zones.has(to)) { zones.set(name, zones.get(to)); more = true; } }
const byCountry = new Map();
for (const [zone, country] of inOrder(zones)) byCountry.set(country, [...(byCountry.get(country) ?? []), zone]);
write("zones.ts", `/** Made by scripts/make-places.mjs from the tz database, which is in the public domain. Do not change it by hand. */

/** The time zones of each country, the old names too, because browsers go on using them. Each stands with one country. */
export const ZONES: Record<string, string> = {
${inOrder(byCountry).map(([country, list]) => `  ${country}: "${list.join(" ")}",`).join("\n")}
};
`);

// ------------------------------------------------------------------ How good it is
const largest = [...known].sort((a, b) => b[1].count - a[1].count), top = largest.slice(0, 1_000), missing = largest.filter(([id]) => !found.has(id));
console.log(`${known.size} cities of more than ${LARGE} people, ${found.size} of them found in the file. Of the 1,000 largest, ${top.filter(([id]) => found.has(id)).length}.`);
console.log(`${rows.size} countries, ${[...rows.values()].flat().length} regions, ${[...large.values()].reduce((sum, list) => sum + list.size, 0)} cities, ${zones.size} time zones. ${[...chosen.values()].reduce((sum, names) => sum + names.size, 0)} cities had more than one spelling, ${[...others.values()].reduce((sum, names) => sum + Object.keys(names).length, 0)} another name.`);
if (process.argv.includes("--missing")) for (const [id, { count, where }] of missing) console.log(id, count, where.join(" "), [...(usual.get(id) ?? [])].slice(0, 3).join(" / "));
