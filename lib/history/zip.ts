/**
 * Reads a zip out of a file without having it in memory: its directory first, and then one file in it after the other, in the
 * pieces that the disk gives. Plausible writes its archives as a stream, so sizes stand only in the directory, at the end.
 */
const DAMAGED = "The zip file is damaged. Download it again.", CUT = "This is not a zip file, or a part of it is missing.", STRANGE = "This zip file was packed in an unusual way. Take the one you downloaded as it is.";
/** What may come out of an archive in all, and what a directory may take up. Nobody's history is as large as that. */
export const MOST_BYTES = 1_000_000_000;
const MOST_DIRECTORY = 2_000_000, END = 22, LONGEST_COMMENT = 65_535;

export interface Packed { name: string; size: number; crc: number; packed: number; method: number; at: number }

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n >>> 0; });
/** The checksum of a zip. Give it the one from before and the next piece. */
export function crc32(bytes: Uint8Array, before = 0): number {
  let sum = ~before;
  for (let i = 0; i < bytes.length; i++) sum = (sum >>> 8) ^ TABLE[(sum ^ bytes[i]) & 255];
  return ~sum >>> 0;
}

const viewOf = async (blob: Blob, from: number, to: number) => new DataView(await blob.slice(from, to).arrayBuffer());
export const isZip = async (blob: Blob): Promise<boolean> => blob.size >= 4 && [0x04034b50, 0x06054b50].includes((await viewOf(blob, 0, 4)).getUint32(0, true));

/** What is in an archive. Everything that a directory claims is checked before anything is unpacked. */
export async function filesIn(zip: Blob, most = MOST_BYTES): Promise<Packed[]> {
  const begins = Math.max(0, zip.size - END - LONGEST_COMMENT), tail = await viewOf(zip, begins, zip.size);
  // A comment can hold anything, so the end counts only when its comment ends with the file.
  const isEnd = (at: number) => tail.getUint32(at, true) === 0x06054b50 && at + END + tail.getUint16(at + 20, true) === tail.byteLength;
  let end = tail.byteLength - END;
  while (end >= 0 && !isEnd(end)) end--;
  if (end < 0) throw new Error(CUT);
  const count = tail.getUint16(end + 10, true), size = tail.getUint32(end + 12, true), from = tail.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || from === 0xffffffff || size > MOST_DIRECTORY) throw new Error(STRANGE);
  if (from + size > begins + end) throw new Error(DAMAGED);
  const directory = await viewOf(zip, from, from + size), files: Packed[] = [];
  let room = most;
  for (let left = count, at = 0; left > 0; left--) {
    if (at + 46 > size || directory.getUint32(at, true) !== 0x02014b50) throw new Error(DAMAGED);
    const [flags, method] = [8, 10].map(by => directory.getUint16(at + by, true)), [crc, packed, whole, start] = [16, 20, 24, 42].map(by => directory.getUint32(at + by, true)), [name, extra, comment] = [28, 30, 32].map(by => directory.getUint16(at + by, true));
    if (at + 46 + name > size) throw new Error(DAMAGED);
    if ((room -= whole) < 0) throw new Error("This file is too large.");
    if ((method !== 0 && method !== 8) || flags & 1) throw new Error(STRANGE);
    if (start + 30 + packed > zip.size) throw new Error(DAMAGED);
    files.push({ name: new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, name)), size: whole, crc, packed, method, at: start });
    at += 46 + name + extra + comment;
  }
  return files;
}

/** The bytes of a blob, piece by piece. Older browsers cannot go through a stream in any other way. */
export async function* bytesOf(blob: Blob | ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = (blob instanceof Blob ? blob.stream() : blob).getReader();
  try { for (;;) { const { done, value } = await reader.read(); if (done) return; yield value; } } finally { reader.cancel().catch(() => {}); }
}

/** One file out of an archive. It stops when more comes out than the directory says, and at the end the checksum has to be right. */
export async function* unpack(zip: Blob, { size, crc, packed, method, at }: Packed): AsyncGenerator<Uint8Array> {
  const head = await viewOf(zip, at, at + 30);
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw new Error(DAMAGED);
  const from = at + 30 + head.getUint16(26, true) + head.getUint16(28, true), data = zip.slice(from, from + packed);
  if (data.size !== packed) throw new Error(DAMAGED);
  let read = 0, sum = 0;
  const pieces = bytesOf(method === 8 ? data.stream().pipeThrough(new DecompressionStream("deflate-raw")) : data);
  try {
    for (;;) {
      const { done, value } = await pieces.next().catch(() => { throw new Error(DAMAGED); });
      if (done) break;
      if ((read += value.length) > size) throw new Error(DAMAGED);
      sum = crc32(value, sum);
      yield value;
    }
  } finally { await pieces.return(undefined).catch(() => {}); }
  if (read !== size || sum !== crc) throw new Error(DAMAGED);
}
