import { crc32, deflateRawSync } from "node:zlib";

/** What can be odd about an archive. */
export interface Packing {
  /** Packs the content, as an archive made on a computer does. Plausible does not. */ packed?: boolean;
  /** Writes sizes and checksums only at the end, as whoever packs while sending does. */ streamed?: boolean;
  comment?: string; method?: number; /** Tells lies about one file. */ lie?: (entry: { size: number; crc: number; packed: number; at: number }) => object;
}
/** A zip made by hand, so that a test can have one that is wrong. */
export function zipOf(files: Record<string, string | Uint8Array>, { packed = false, streamed = false, comment = "", method, lie }: Packing = {}): Blob {
  const parts: Buffer[] = [], directory: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const text = Buffer.from(content), data = packed ? deflateRawSync(text) : text, how = method ?? (packed ? 8 : 0), title = Buffer.from(name);
    const true_ = { size: text.length, crc: crc32(text), packed: data.length, at }, said = { ...true_, ...lie?.(true_) };
    const fields = (first: number, sizes: typeof said, more: number) => { const head = Buffer.alloc(more); head.writeUInt32LE(first); return { head, sizes }; };
    const local = fields(0x04034b50, streamed ? { ...said, size: 0, crc: 0, packed: 0 } : said, 30).head;
    local.writeUInt16LE(20, 4); local.writeUInt16LE(streamed ? 8 : 0, 6); local.writeUInt16LE(how, 8);
    if (!streamed) { local.writeUInt32LE(said.crc, 14); local.writeUInt32LE(said.packed, 18); local.writeUInt32LE(said.size, 22); }
    local.writeUInt16LE(title.length, 26);
    const after = Buffer.alloc(streamed ? 16 : 0);
    if (streamed) { after.writeUInt32LE(0x08074b50); after.writeUInt32LE(true_.crc, 4); after.writeUInt32LE(true_.packed, 8); after.writeUInt32LE(true_.size, 12); }
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(streamed ? 8 : 0, 8); entry.writeUInt16LE(how, 10);
    entry.writeUInt32LE(said.crc >>> 0, 16); entry.writeUInt32LE(said.packed, 20); entry.writeUInt32LE(said.size, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(said.at, 42);
    parts.push(local, title, data, after); directory.push(entry, title);
    at += local.length + title.length + data.length + after.length;
  }
  const list = Buffer.concat(directory), end = Buffer.alloc(22), said = Buffer.from(comment), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16); end.writeUInt16LE(said.length, 20);
  return new Blob([Buffer.concat([...parts, list, end, said])]);
}
