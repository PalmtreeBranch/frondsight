import { promisify } from "node:util";
import { constants, crc32, deflateRaw } from "node:zlib";

const pack = promisify(deflateRaw);
/** Numbers the way an archive holds them, each with its size in bytes. */
const bytes = (...numbers: [size: 2 | 4 | 8, value: number][]) => Buffer.concat(numbers.map(([size, value]) => { const all = Buffer.alloc(8); all.writeBigUInt64LE(BigInt(value)); return all.subarray(0, size); }));
/** The largest number in four bytes. It stands where one is larger, which then follows in eight. That is called Zip64. */
const FULL = 0xffffffff;

/**
 * An archive of a few files whose size nobody knows before they were read. It comes in pieces and holds one page at a time,
 * so it can be as large as it wants to be. Every page is packed on its own, and an empty block ends the file.
 */
export async function* zip(files: Iterable<{ name: string; pages: AsyncIterable<Uint8Array> }>, at = new Date(), most = FULL): AsyncGenerator<Uint8Array> {
  const hour = at.getUTCHours() << 11 | at.getUTCMinutes() << 5 | at.getUTCSeconds() >> 1, day = (at.getUTCFullYear() - 1980) << 9 | (at.getUTCMonth() + 1) << 5 | at.getUTCDate();
  // The name is in UTF-8, the sizes come after the file, and it is packed.
  const how = bytes([2, 0x0808], [2, 8], [2, hour], [2, day]), list: Buffer[] = [];
  let offset = 0, entries = 0;
  const count = (piece: Uint8Array) => { offset += piece.length; return piece; };
  for (const { name, pages } of files) {
    const title = Buffer.from(name), start = offset;
    let sum = 0, size = 0, packed = 2;
    yield count(Buffer.concat([bytes([4, 0x04034b50], [2, 20]), how, bytes([4, 0], [4, 0], [4, 0], [2, title.length], [2, 0]), title]));
    for await (const page of pages) {
      const piece = await pack(page, { level: 1, finishFlush: constants.Z_SYNC_FLUSH });
      sum = crc32(page, sum); size += page.length; packed += piece.length; yield count(piece);
    }
    const large = size >= most || packed >= most, far = large || start >= most, wide = large ? 8 : 4, needs = far ? 45 : 20;
    yield count(Buffer.concat([Buffer.from([3, 0]), bytes([4, 0x08074b50], [4, sum], [wide, packed], [wide, size])]));
    list.push(bytes([4, 0x02014b50], [2, needs], [2, needs]), how, bytes([4, sum], [4, far ? FULL : packed], [4, far ? FULL : size], [2, title.length], [2, far ? 28 : 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, far ? FULL : start]), title);
    if (far) list.push(bytes([2, 1], [2, 24], [8, size], [8, packed], [8, start]));
    entries++;
  }
  const index = Buffer.concat(list), far = offset >= most;
  yield Buffer.concat([index, ...(far ? [bytes([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, entries], [8, entries], [8, index.length], [8, offset]), bytes([4, 0x07064b50], [4, 0], [8, offset + index.length], [4, 1])] : []),
    bytes([4, 0x06054b50], [2, 0], [2, 0], [2, entries], [2, entries], [4, index.length], [4, far ? FULL : offset], [2, 0])]);
}
