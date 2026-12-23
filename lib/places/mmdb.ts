import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isIP } from "node:net";

/**
 * Reads .mmdb files: DB-IP Lite, GeoLite2, IP2Location's MMDB and others. Written from the description of the format,
 * version 2.0 (https://maxmind.github.io/MaxMind-DB/). The file stays on disk and 4 MB of blocks are kept in memory,
 * because a city database is larger than everything else in this process together.
 */

const BLOCK = 4_096, MARK = Buffer.from("\xab\xcd\xefMaxMind.com", "latin1"), damaged = (what: string) => new Error(`The places file is damaged: ${what}.`);

export type Found = { record: any; prefix: number };
export type Mmdb = {
  type: string; built: Date; get: (ip: string) => Found | null;
  /** Every value of the file in its order, also the parts that several records share. */ all: () => Generator<any>;
  close: () => void;
};

/** Four bytes for IPv4, also when it is written as ::ffff:1.2.3.4, and sixteen for IPv6. */
export function addressBytes(ip: string): Buffer | null {
  const kind = isIP(ip);
  if (kind === 4) return Buffer.from(ip.split(".").map(Number));
  if (kind !== 6) return null;
  const hex = ip.replace(/%.*$/, "").replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${(a * 256 + +b).toString(16)}:${(c * 256 + +d).toString(16)}`);
  const [head, tail] = hex.split("::").map(part => part ? part.split(":") : []);
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail] : head;
  const bytes = Buffer.from(groups.map(group => group.padStart(4, "0")).join(""), "hex");
  return bytes.subarray(0, 12).equals(Buffer.from("00000000000000000000ffff", "hex")) ? bytes.subarray(12) : bytes;
}

/** `blocks` of 4 KB stay in memory once they were read. With `Infinity` that is the whole file in the end, for a script that reads all of it. */
export function openMmdb(path: string, blocks = 1_024): Mmdb {
  const fd = openSync(path, "r"), length = fstatSync(fd).size, keep = Math.max(1, Math.min(blocks, Math.ceil(length / BLOCK)));
  const memory = Buffer.allocUnsafeSlow(BLOCK * keep), held = new Int32Array(keep).fill(-1);
  let end = length; // the file's, and once its description is read, the end of the data
  /** Where block `n` lies in `memory`. Each block has one place there, and the next block that needs it takes it over. */
  const load = (n: number): number => {
    const slot = n % keep, size = Math.min(BLOCK, length - n * BLOCK);
    if (held[slot] !== n) { held[slot] = -1; if (readSync(fd, memory, slot * BLOCK, size, n * BLOCK) !== size) throw damaged("it became shorter"); held[slot] = n; }
    return slot * BLOCK;
  };
  const check = (at: number, size: number) => { if (!(at >= 0 && at + size <= end)) throw damaged("something points outside of it"); };
  /** What this returns is only valid until the next read. */
  const bytes = (at: number, size: number): Buffer => {
    check(at, size);
    const from = at % BLOCK;
    if (from + size <= BLOCK) { const start = load((at - from) / BLOCK) + from; return memory.subarray(start, start + size); }
    const joined = Buffer.allocUnsafe(size);
    for (let done = 0; done < size;) { const skip = (at + done) % BLOCK, start = load((at + done - skip) / BLOCK); done += memory.copy(joined, done, start + skip, start + BLOCK); }
    return joined;
  };
  const uint = (at: number, size: number): number => {
    if (!size) return 0;
    const from = at % BLOCK;
    if (from + size > BLOCK) return bytes(at, size).readUIntBE(0, size);
    check(at, size);
    return memory.readUIntBE(load((at - from) / BLOCK) + from, size);
  };

  /** The value at `at`, and where the next one starts. Pointers count from `base`. The limits are those the format advises. */
  let values = 0, text = 0, seen: Map<number, any> | undefined;
  const value = (at: number, base: number, depth: number): [any, number] => {
    if (depth > 512) throw damaged("a record is too deep");
    const control = uint(at++, 1);
    let type = control >> 5, size = control & 31;
    if (type === 1) {
      const kind = size >> 3, target = kind === 3 ? uint(at, 4) : (size & 7) * 256 ** (kind + 1) + uint(at, kind + 1) + [0, 2_048, 526_336][kind];
      let item = seen?.get(target);
      if (item === undefined) {
        if (uint(base + target, 1) >> 5 === 1) throw damaged("a pointer leads to a pointer");
        item = value(base + target, base, depth + 1)[0];
        seen?.set(target, item);
      }
      return [item, at + kind + 1];
    }
    if (--values < 0) throw damaged("a record is too large");
    if (type === 0 && (type = 7 + uint(at++, 1)) === 7) throw damaged("a value of kind 0");
    if (size > 28) { const more = size - 28; size = [29, 285, 65_821][more - 1] + uint(at, more); at += more; }
    if (type === 7 || type === 11) {
      const map = type === 7, list: any[] = [], named: Record<string, any> = Object.create(null);
      for (let i = 0; i < size; i++) {
        let key: any, item: any;
        if (map) { [key, at] = value(at, base, depth + 1); if (typeof key !== "string" || (end === length && key in named)) throw damaged("a name is not text, or stands twice in its description"); }
        [item, at] = value(at, base, depth + 1);
        if (map) named[key] = item; else list.push(item);
      }
      return [map ? named : list, at];
    }
    if (type === 14 && size < 2) return [size === 1, at];
    if ((text -= size) < 0) throw damaged("a record is too large");
    const raw = bytes(at, size), next = at + size;
    if (type === 2) return [raw.toString("utf8"), next];
    if (type === 3 && size === 8) return [raw.readDoubleBE(0), next];
    if (type === 15 && size === 4) return [raw.readFloatBE(0), next];
    if (type === 4) return [Buffer.from(raw), next];
    if (type === 8 && size <= 4) return [size === 4 ? raw.readInt32BE(0) : uint(at, size), next];
    if ((type === 5 && size <= 2) || (type === 6 && size <= 4)) return [uint(at, size), next];
    if ((type === 9 && size <= 8) || (type === 10 && size <= 16)) return [BigInt(`0x0${raw.toString("hex")}`), next];
    throw damaged(`a value of kind ${type} and size ${size}`);
  };
  const read = (at: number, base: number) => { values = 65_536; text = 2_097_152; return value(at, base, 0)[0]; };

  try {
    const from = Math.max(0, length - 131_072), last = Buffer.from(bytes(from, length - from)), mark = last.lastIndexOf(MARK);
    if (mark < 0) throw damaged("it is no .mmdb file");
    const start = from + mark + MARK.length, about = read(start, start), nodes = about.node_count, bits = about.record_size, built = about.build_epoch;
    if (about.binary_format_major_version !== 2 || ![24, 28, 32].includes(bits) || ![4, 6].includes(about.ip_version) || !Number.isInteger(nodes) || typeof about.database_type !== "string" || !["number", "bigint"].includes(typeof built) || !(built <= 8.64e12)) throw damaged("its description");
    const width = bits / 4, tree = nodes * width;
    if (tree + 16 > from + mark) throw damaged("it is shorter than its tree");
    end = from + mark;
    const step = (node: number, bit: number): number => {
      const at = node * width;
      if (bits !== 28) return uint(at + bit * width / 2, width / 2);
      const middle = uint(at + 3, 1);
      return (bit ? middle & 15 : middle >> 4) * 2 ** 24 + uint(at + bit * 4, 3);
    };
    // IPv4 lies below 96 zero bits in a tree for both kinds. Those steps are the same for every address.
    let v4 = 0, open = true;
    // Its number may belong to another file by now.
    const closed = () => new Error("The places file was closed.");
    if (about.ip_version === 6) for (let i = 0; i < 96 && v4 < nodes; i++) v4 = step(v4, 0);
    const get = (ip: string): Found | null => {
      if (!open) throw closed();
      const address = addressBytes(ip);
      if (!address || (address.length === 16 && about.ip_version === 4)) return null;
      let node = address.length === 4 ? v4 : 0, prefix = 0;
      for (; prefix < address.length * 8 && node < nodes; prefix++) node = step(node, address[prefix >> 3] >> (7 - (prefix & 7)) & 1);
      if (node !== nodes && node < nodes + 16) throw damaged("the tree leads nowhere");
      return node === nodes ? null : { record: read(node - nodes + tree, tree + 16), prefix };
    };
    function* all() {
      const shared = new Map<number, any>();
      for (let at = tree + 16, item: any; at < end;) {
        if (!open) throw closed();
        // What several records share is read once. Lookups in between do without, because they keep nothing.
        if (shared.size > 50_000) shared.clear();
        seen = shared; values = 65_536; text = 2_097_152;
        try { [item, at] = value(at, tree + 16, 0); } finally { seen = undefined; }
        yield item;
      }
    }
    return { type: about.database_type, built: new Date(Number(built) * 1_000), get, all, close: () => { if (open) closeSync(fd); open = false; } };
  } catch (error) { closeSync(fd); throw error; }
}
