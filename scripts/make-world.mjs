/**
 * Makes components/map/world.ts, the outlines and middle points of all countries, from Natural Earth. Its data is in the
 * public domain. Get ne_110m_admin_0_countries.geojson and ne_10m_admin_0_map_units.geojson from the folder "geojson" of
 * github.com/nvkelso/natural-earth-vector, then: node scripts/make-world.mjs <folder with both files>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2];
if (!folder) { console.error("Say where the files are: node scripts/make-world.mjs <folder>"); process.exit(1); }
const read = name => JSON.parse(readFileSync(join(folder, name), "utf8")).features;
const codeOf = ({ ISO_A2_EH, ISO_A2, WB_A2 }) => [ISO_A2_EH, ISO_A2, WB_A2].find(code => /^[A-Z]{2}$/.test(code ?? "")) ?? "";
const tenth = number => Math.round(number * 10);

/** Every country as a list of rings, each a list of points in tenths of a degree. A ring does not repeat its first point. */
const world = new Map(), add = (code, ring) => world.set(code, [...(world.get(code) ?? []), ring]);
function outline(points) {
  const ring = points.map(([lon, lat]) => [tenth(lon), tenth(lat)]).filter(([, lat]) => lat > -899);
  return ring.filter(([lon, lat], i) => { const [before, below] = ring[(i || ring.length) - 1]; return lon !== before || lat !== below; });
}

const middles = {}, countries = read("ne_110m_admin_0_countries.geojson");
for (const { properties, geometry } of countries) {
  const code = codeOf(properties), name = properties.NAME;
  if (code) middles[code] = [tenth(properties.LABEL_X), tenth(properties.LABEL_Y)];
  for (const points of geometry.type === "Polygon" ? geometry.coordinates : geometry.coordinates.flat()) {
    const ring = outline(points);
    if (ring.length < 3) { console.log(`${name}: left out ${ring.length} points near ${points[0]}`); continue; }
    // The source draws who holds a place. These four are drawn as the United Nations see them.
    if (name === "Russia" && ring.every(([x, y]) => x > 320 && x < 370 && y > 440 && y < 465)) add("UA", ring);
    else if (name === "N. Cyprus") add("CY", ring);
    else if (name === "Somaliland") add("SO", ring);
    // These two have codes of their own, and a visitor there arrives with it.
    else if (name === "France" && ring.every(([x]) => x < -500)) add("GF", ring);
    else if (name === "Norway" && ring.every(([, y]) => y > 740)) add("SJ", ring);
    else if (name === "Morocco") for (const [country, part] of cut(ring, 277)) add(country, part);
    else if (!code) throw new Error(`No code for ${name}`);
    else add(code, ring);
  }
}

/** Morocco ends at a parallel, and Western Sahara begins there. */
function cut(ring, parallel) {
  const south = ring.map(([, lat]) => lat <= parallel), from = ring.findIndex((_, i) => south[i] && !south[(i || ring.length) - 1]);
  const turned = [...ring.slice(from), ...ring.slice(0, from)], ends = turned.findIndex(([, lat]) => lat > parallel);
  return [["EH", turned.slice(0, ends)], ["MA", [...turned.slice(ends - 1), turned[0]]]];
}

/** Two rings that touch along a line become one: the line between them goes. */
function joined(a, b) {
  const same = ([x, y], [u, v]) => x === u && y === v, at = b.map(point => a.findIndex(other => same(point, other)));
  for (let i = 0; i < b.length; i++) {
    const before = (i || b.length) - 1;
    if (at[i] < 0 || at[before] >= 0) continue;
    let length = 1;
    while (length < b.length && at[(i + length) % b.length] >= 0) length++;
    if (length < 2) continue;
    const first = at[i], last = at[(i + length - 1) % b.length], around = (ring, start, end) => { const points = []; for (let j = start; ; j = (j + 1) % ring.length) { points.push(ring[j]); if (j === end) return points; } };
    return [...around(a, first, last), ...around(b, (i + length - 1) % b.length, i).slice(1, -1)];
  }
}
for (const [code, rings] of world) {
  // What lies beyond the date line is written as going on in the same direction, so that no country is cut in two.
  const parts = rings.map(ring => (rings.length > 1 && ring.some(([lon]) => lon === -1800) && code !== "AQ" ? ring.map(([lon, lat]) => [lon + 3600, lat]) : ring));
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const one = joined(parts[i], parts[j]); if (one) { parts[i] = one; parts.splice(j, 1); j = i; } }
  world.set(code, parts);
}

// Islands and other small countries have no outline at this size. With a point of their own nobody is missing.
for (const { properties } of read("ne_10m_admin_0_map_units.geojson")) { const code = codeOf(properties); if (code) middles[code] ??= [tenth(properties.LABEL_X), tenth(properties.LABEL_Y)]; }

/** Steps from point to point, five bits to a letter. The sixth bit says that more of the same number follows. */
const LETTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
const write = number => { let rest = number < 0 ? -2 * number - 1 : 2 * number, text = ""; do { const five = rest & 31; rest >>= 5; text += LETTERS[five | (rest ? 32 : 0)]; } while (rest); return text; };
const pack = ring => { let x = 0, y = 0, text = ""; for (const [lon, lat] of ring) { text += write(lon - x) + write(lat - y); x = lon; y = lat; } return text; };

const rows = entries => entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, value]) => `  ${code}: ${JSON.stringify(value)},`).join("\n");
writeFileSync(new URL("../components/map/world.ts", import.meta.url), `/** Made by scripts/make-world.mjs from Natural Earth, which is in the public domain. Do not change it by hand. */

/** The outlines of each country, packed by that script and unpacked by shapes.ts. Fill them by the even-odd rule: a ring inside another is a hole. */
export const OUTLINES: Record<string, string> = {
${rows([...world].map(([code, rings]) => [code, rings.map(pack).join(" ")]))}
};

/** A point inside each country, as longitude and latitude in tenths of a degree. */
export const MIDDLES: Record<string, [number, number]> = {
${rows(Object.entries(middles))}
};
`);
console.log(`${world.size} countries with an outline, ${Object.keys(middles).length} with a point.`);
