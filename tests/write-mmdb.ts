import { addressBytes } from "../lib/places/mmdb.ts";

/**
 * Writes a small .mmdb file, so that tests need no file of somebody else. Not for large ones. Text that was written before
 * is replaced by a pointer, as the real files do. `networks` go from wide to narrow: a later one cuts into an earlier one.
 */
export function writeMmdb(networks: [cidr: string, record: object][], about: { type?: string; bits?: 24 | 28 | 32; built?: Date; ipv6?: boolean } = {}): Buffer {
  const { type = "DBIP-City-Lite", bits = 28, built = new Date("2026-12-01T02:42:46Z"), ipv6 = true } = about, nodes: [number, number][] = [[-1, -1]], width = bits / 4;
  const data: Buffer[] = [], known = new Map<string, number>(), records = new Map<string, number>(); let size = 0;
  const control = (kind: number, length: number): Buffer => {
    const [low, more] = length < 29 ? [length, 0] : length < 285 ? [29, 1] : length < 65_821 ? [30, 2] : [31, 3], head = kind < 8 ? [kind << 5 | low] : [low, kind - 7], rest = Buffer.alloc(more);
    if (more) rest.writeUIntBE(length - [29, 285, 65_821][more - 1], 0, more);
    return Buffer.concat([Buffer.from(head), rest]);
  };
  const pointer = (to: number): Buffer => {
    if (to < 2_048) return Buffer.from([0x20 | to >> 8, to & 255]);
    const at = to - 2_048; if (at >= 1 << 19) throw new Error("too much data for this small writer");
    return Buffer.from([0x28 | at >> 16, at >> 8 & 255, at & 255]);
  };
  const encode = (value: any, put: (part: Buffer) => void, at: () => number, seen: Map<string, number> | null): void => {
    if (typeof value === "string") {
      const raw = Buffer.from(value), before = seen?.get(value);
      if (before !== undefined && raw.length > 2) return put(pointer(before));
      seen?.set(value, at()); put(control(2, raw.length)); put(raw);
    } else if (typeof value === "boolean") put(control(14, +value));
    else if (typeof value === "bigint") { const hex = value.toString(16), raw = Buffer.from(hex.padStart(hex.length + hex.length % 2, "0"), "hex"); put(control(9, raw.length)); put(raw); }
    else if (typeof value === "number" && Number.isInteger(value) && value >= 0) { const raw = Buffer.alloc(4); raw.writeUInt32BE(value); const short = raw.subarray(4 - Math.ceil((32 - Math.clz32(value)) / 8)); put(control(6, short.length)); put(short); }
    else if (typeof value === "number") { const raw = Buffer.alloc(8); raw.writeDoubleBE(value); put(control(3, 8)); put(raw); }
    else if (Array.isArray(value)) { put(control(11, value.length)); for (const item of value) encode(item, put, at, seen); }
    else { const pairs = Object.entries(value); put(control(7, pairs.length)); for (const [key, item] of pairs) { encode(key, put, at, seen); encode(item, put, at, seen); } }
  };
  const store = (record: object): number => { const id = JSON.stringify(record), old = records.get(id); if (old !== undefined) return old; const start = size; records.set(id, start); encode(record, part => { data.push(part); size += part.length; }, () => size, known); return start; };
  for (const [cidr, record] of networks) {
    const [ip, bitsUsed] = cidr.split("/"), address = addressBytes(ip)!, path = Buffer.concat([Buffer.alloc(ipv6 && address.length === 4 ? 12 : 0), address]), depth = +bitsUsed + (path.length - address.length) * 8, leaf = -2 - store(record);
    if (!depth) throw new Error("a network needs at least one bit");
    let node = 0;
    for (let i = 0; i < depth; i++) {
      const bit = path[i >> 3] >> (7 - (i & 7)) & 1;
      if (i === depth - 1) { nodes[node][bit] = leaf; break; }
      if (nodes[node][bit] < 0) { const was = nodes[node][bit]; nodes.push([was, was]); nodes[node][bit] = nodes.length - 1; }
      node = nodes[node][bit];
    }
  }
  const tree = Buffer.alloc(nodes.length * width), number = (to: number) => to === -1 ? nodes.length : to < -1 ? nodes.length + 16 + (-2 - to) : to;
  nodes.forEach(([a, b], n) => {
    const left = number(a), right = number(b), at = n * width;
    if (bits !== 28) { tree.writeUIntBE(left, at, width / 2); tree.writeUIntBE(right, at + width / 2, width / 2); return; }
    tree.writeUIntBE(left % 2 ** 24, at, 3); tree[at + 3] = Math.floor(left / 2 ** 24) << 4 | Math.floor(right / 2 ** 24); tree.writeUIntBE(right % 2 ** 24, at + 4, 3);
  });
  const end: Buffer[] = [];
  encode({ binary_format_major_version: 2, binary_format_minor_version: 0, build_epoch: BigInt(built.getTime() / 1_000), database_type: type, description: { en: "A small file for tests" }, ip_version: ipv6 ? 6 : 4, languages: ["en"], node_count: nodes.length, record_size: bits }, part => end.push(part), () => 0, null);
  return Buffer.concat([tree, Buffer.alloc(16), ...data, Buffer.from("\xab\xcd\xefMaxMind.com", "latin1"), ...end]);
}

const named = (en: string) => ({ names: { en } });
/** A record as DB-IP writes it: names without codes, the district of a large city in brackets, and a point somewhere in it. */
export const at = (country: string, region: string | null, city: string | null, latitude: number, longitude: number) => ({
  ...(city ? { city: named(city) } : {}), continent: { code: "EU", geoname_id: 6_255_148, ...named("Europe") }, country: { iso_code: country, is_in_european_union: true, ...named(country) }, location: { latitude, longitude }, ...(region ? { subdivisions: [named(region)] } : {}),
});
/** Networks that belong to nobody, and one of Google's, which every whole file knows. */
export const NETWORKS: [cidr: string, record: object][] = [
  ["8.8.8.0/24", at("US", "California", "Mountain View", 37.422, -122.085)],
  ["192.0.2.0/24", at("SE", "Stockholm", "Stockholm (Norrmalm)", 59.342, 18.0623)],
  ["198.51.100.0/25", at("DE", "Baden-Wurttemberg", "Stuttgart (Stuttgart-Mitte)", 48.7758, 9.18293)],
  ["198.51.100.128/25", at("CH", "Zurich", "Zurich (Zürich (Kreis 11) / Oerlikon)", 47.4091, 8.54907)],
  ["203.0.113.0/28", at("SG", null, "Singapore (Geylang)", 1.31894, 103.894)],
  ["203.0.113.7/32", at("ZZ", null, null, 0, 0)],
  ["2001:db8::/32", at("US", "California", "Mountain View", 37.422, -122.085)],
  ["2001:db8:47::/48", at("NO", "Akershus", "Lillestrøm", 59.956, 11.0492)],
];
