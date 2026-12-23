import { setImmediate as turn } from "node:timers/promises";
import { createGunzip, createGzip } from "node:zlib";
import { mayNameBot } from "./known.ts";

/**
 * What a server, a network or a script tells us about the requests to a site: one object, an array or lines, plain or packed. The
 * log of a whole site has mostly people in it. Their lines are thrown away as they come by, and nothing in here logs or keeps
 * any of a body, also when it cannot be read.
 */

/** In bytes. Beyond the first a body goes through the line for long work, an array may have the second and lines the third, unpacked. */
export const SMALL = 100_000, ARRAY = 1_100_000, LINES = 10_000_000;
/** A line may have so many letters, and after so many lines the others have their turn. */
const LINE = 64_000, TURN = 200;

/** A request in one form, whoever told us about it. Everything in it was written by strangers. */
export interface Sent {
  /** Several records with the same id are one request. */ id?: unknown;
  url?: unknown; method?: unknown; agent?: unknown; ip?: unknown; status?: unknown; time?: unknown;
  signature?: unknown; signatureInput?: unknown; signatureAgent?: unknown;
}

const isPacked = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;
/** Packs what comes in, piece by piece. */
function packing() {
  const stream = createGzip({ level: 1 }), out: Buffer[] = [], ended = new Promise<void>((resolve, reject) => { stream.on("end", resolve).on("error", reject); });
  stream.on("data", (piece: Buffer) => { out.push(piece); });
  ended.catch(() => {});
  return {
    push: (piece: Uint8Array) => new Promise<void>((resolve, reject) => { stream.write(piece, error => (error ? reject(error) : resolve())); }),
    end: async () => { stream.end(); await ended; return Buffer.concat(out); },
    stop: () => { stream.destroy(); },
  };
}

/**
 * A body as it came, or null when it has more than any of them may have. It can have to wait in line, and there it is held
 * packed: a plain one that is large is packed while it comes in.
 */
export async function holdBody(body: AsyncIterable<Uint8Array> | null): Promise<{ bytes: Buffer; large: boolean } | null> {
  const pieces: Uint8Array[] = [];
  let size = 0, pack: ReturnType<typeof packing> | undefined;
  try {
    // Going out of the loop early ends the stream.
    for await (const piece of body ?? []) {
      if ((size += piece.length) > LINES) return null;
      if (pack) { await pack.push(piece); continue; }
      pieces.push(piece);
      if (size <= SMALL || isPacked(pieces[0].length > 1 ? pieces[0] : Buffer.concat(pieces))) continue;
      pack = packing();
      for (const early of pieces.splice(0)) await pack.push(early);
    }
    return { bytes: pack ? await pack.end() : Buffer.concat(pieces), large: size > SMALL };
  } finally { pack?.stop(); }
}

/** The text of a body, piece by piece. Whether it is packed is seen by its first bytes: what a header says about it can be wrong. */
async function* textOf(bytes: Buffer, most: number): AsyncGenerator<string> {
  const decoder = new TextDecoder(), slices = function* () { for (let i = 0; i < bytes.length; i += 65_536) yield bytes.subarray(i, i + 65_536); };
  let size = 0, source: Iterable<Buffer> | AsyncIterable<Buffer> = slices();
  if (isPacked(bytes)) { const gunzip = createGunzip({ chunkSize: 65_536 }); gunzip.end(bytes); source = gunzip; }
  for await (const piece of source) { if ((size += piece.length) > most) throw new TooLarge(); yield decoder.decode(piece, { stream: true }); }
  yield decoder.decode();
}
class TooLarge extends Error {}

export type Problem = /** More than `most` in all. */ "large" | /** An array with more than an array may have. */ "array" | /** Broken off, or packed wrong. Nothing of it counts. */ "broken";
/**
 * Goes through a body and hands over what it finds: a request, or a word for a line that is about a person or cannot be read.
 * `site` is the address for ordinary logs of a server, which do not name it. Gives a problem when nothing of it may count.
 */
export async function readRecords(bytes: Buffer, { most, site }: { most: number; site?: string }, take: (record: Sent | "person" | "odd" | "same") => void): Promise<Problem | undefined> {
  let held = "", whole = true, skipping = false, count = 0;
  const next = async () => { if (++count % TURN === 0) await turn(); };
  const line = (text: string) => {
    const from = text.trimStart();
    if (!from) return;
    if (from.length > LINE) take("odd"); else if (!mayNameBot(from)) take("person"); else take(from.startsWith("{") ? record(parsed(from)) : logged(from, site));
  };
  const lines = async () => {
    let from = 0;
    for (let end: number; (end = held.indexOf("\n", from)) >= 0; from = end + 1) { if (skipping) skipping = false; else line(held.slice(from, end)); await next(); }
    held = held.slice(from);
    // A line without an end must not fill the memory.
    if (held.length > LINE) { if (!skipping) take("odd"); skipping = true; held = ""; }
  };
  try {
    for await (const piece of textOf(bytes, most)) {
      held += piece;
      // An array can only be read as a whole.
      if (whole && held.length <= ARRAY) continue;
      if (whole && /^\s*\[/.test(held)) return "array";
      whole = false;
      await lines();
    }
  } catch (error) { return error instanceof TooLarge ? "large" : "broken"; }
  if (!whole) { if (!skipping) line(held); return undefined; }
  const start = held.trimStart()[0];
  if (start === "[" || start === "{") {
    const body = parsed(held);
    if (body) { for (const one of Array.isArray(body) ? body : [body]) { take(record(one)); await next(); } return undefined; }
    // Half a list, and not lines that each are a list of their own.
    if (start === "[" && parsed(held.trimStart().split("\n", 1)[0]) === undefined) return "broken";
  }
  await lines();
  if (!skipping) line(held);
  return undefined;
}

type Fields = Record<string, any>;
const parsed = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);
/** One record of any sender that we know, told apart by its names. */
function record(value: unknown): Sent | "odd" | "same" {
  if (!value || typeof value !== "object") return "odd";
  const r = value as Fields;
  // Vercel. A page that renews itself is no visit.
  if (r.proxy && typeof r.proxy === "object") { const p = r.proxy as Fields; return p.statusCode === -1 ? "same" : { id: r.requestId, url: `${p.scheme ?? "https"}://${p.host}${p.path ?? "/"}`, method: p.method, agent: first(p.userAgent), ip: p.clientIp, status: p.statusCode ?? r.statusCode, time: p.timestamp ?? r.timestamp }; }
  // Cloudflare. What one of the customer's own Workers asked for is the same request once more.
  if (r.ClientRequestUserAgent !== undefined) return ["eyeball", "1", 1, undefined, null, ""].includes(r.ClientRequestSource) ? { id: r.RayID, url: `https://${r.ClientRequestHost}${r.ClientRequestPath ?? r.ClientRequestURI ?? "/"}`, method: r.ClientRequestMethod, agent: r.ClientRequestUserAgent, ip: r.ClientIP, status: r.EdgeResponseStatus, time: r.EdgeStartTimestamp } : "same";
  // Netlify.
  if (r.log_type === "traffic") return { id: r.request_id, url: r.url, method: r.method, agent: r.user_agent, ip: r.client_ip, status: r.status_code, time: r.timestamp };
  // Caddy.
  if (r.request?.headers) { const q = r.request as Fields, header = (name: string) => first(q.headers[name]); return { url: `${q.tls ? "https" : "http"}://${q.host}${q.uri ?? "/"}`, method: q.method, agent: header("User-Agent"), ip: q.client_ip ?? q.remote_ip, status: r.status, time: r.ts, signature: header("Signature"), signatureInput: header("Signature-Input"), signatureAgent: header("Signature-Agent") }; }
  // Our own.
  return typeof r.ua === "string" ? { id: r.id, url: r.url, method: r.method, agent: r.ua, ip: r.ip, status: r.status, time: r.time ?? Date.now(), signature: r.signature, signatureInput: r.signatureInput, signatureAgent: r.signatureAgent } : "odd";
}

const QUOTED = '"((?:[^"\\\\]|\\\\.)*)"', LOGGED = new RegExp(`^(\\S+) \\S+ \\S+ \\[(\\d\\d)/(\\w{3})/(\\d{4}):(\\d\\d:\\d\\d:\\d\\d) ([+-]\\d\\d)(\\d\\d)\\] ${QUOTED} (\\d{3}) \\S+ ${QUOTED} ${QUOTED}`), MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
/** The usual line of Nginx and Apache ("combined", also with more behind it). It has no host, so the address of the site comes with the request to us. */
function logged(line: string, site: string | undefined): Sent | "odd" {
  const match = site ? LOGGED.exec(line) : null, month = match ? MONTHS.indexOf(match[3]) / 3 + 1 : 0, [method, path] = match?.[8].split(" ") ?? [];
  if (!match || !Number.isInteger(month) || month < 1 || !path?.startsWith("/")) return "odd";
  return { url: `${site}${path}`, method, agent: match[11], ip: match[1], status: Number(match[9]), time: `${match[4]}-${String(month).padStart(2, "0")}-${match[2]}T${match[5]}${match[6]}:${match[7]}` };
}

/** A time in milliseconds, from a text or a number of seconds, milliseconds, microseconds or nanoseconds. NaN for anything else. */
export function when(time: unknown): number {
  const value = typeof time === "string" && /^\d{1,20}$/.test(time) ? Number(time) : time;
  if (typeof value === "number") return Math.round(value < 1e11 ? value * 1_000 : value < 1e14 ? value : value < 1e17 ? value / 1_000 : value / 1e6);
  return typeof value === "string" && value.length <= 40 ? Date.parse(value) : Number.NaN;
}
