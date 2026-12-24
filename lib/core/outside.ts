import { request, type IncomingMessage } from "node:http";
import { connect as open, isIP, type Socket } from "node:net";
import type { Readable } from "node:stream";
import { connect as encrypt, type TLSSocket } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { VERSION } from "../version.ts";
import { hosted } from "./env.ts";
import { addressesOf } from "./public-address.ts";

/**
 * Calls to services on the internet, with a limit for the time and for the size of what comes back, and without following
 * where an answer leads. When many customers share this server, every address goes through a guard as well: it has to lead to
 * the internet, and never to this machine or its neighbours. Only a call that says `ours` goes without it.
 */
type Why = "address" | "private" | "unknown" | "silent" | "certificate" | "large" | "elsewhere" | "strange" | "other";
const SAID: Record<Why, string> = {
  address: "This is not an address that can be called. It has to begin with https://.",
  private: "This address leads into a network of its own. Only addresses on the internet can be called.",
  unknown: "There is no host with this name. Check the address for typing mistakes.",
  silent: "Nobody answered in time.",
  certificate: "The certificate over there is not valid for this address, so nothing was sent.",
  large: "The answer was too large.",
  elsewhere: "This address leads on to another one. Give that one instead.",
  strange: "The answer broke off, or could not be read.",
  other: "This address belongs to another service.",
};
/** A call that led to nothing, in words for the page where the address or the service was set up. */
export class OutsideProblem extends Error {
  readonly why: Why;
  constructor(why: Why, text = SAID[why]) { super(text); this.name = "OutsideProblem"; this.why = why; }
}

export interface Call {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>;
  /** The address stands in our own code. Never for one that somebody typed, or that came out of an answer. */ ours?: boolean;
  /** The only hosts that may be called, such as `hooks.example.com`, or `*.example.com` for whatever stands below it. */ hosts?: readonly string[];
  /** The most bytes that may come back, unpacked. */ most?: number;
  /** Milliseconds for one try, from the first byte to the last. */ timeout?: number;
  /** How often to ask while the other side is busy, broken or silent. */ tries?: number;
  /** How many times the answer may lead to another address. Only for what is read. */ follow?: number;
  /** Ends the call. What it was ended with comes out. */ signal?: AbortSignal;
  /** Goes through the guard on every install, because the address stands in a page that somebody else wrote. */ guard?: true;
  /** What goes beyond `most` is left there, and the beginning is the answer. */ cut?: true;
}
export interface Answer { ok: boolean; status: number; headers: Headers; body: Buffer; /** Where it came from in the end. */ address: string; text(): string; json(): any }

/** How tests reach made-up services on this machine. They put it on `globalThis`. What it finds is checked all the same. */
export interface Outside {
  /** The address to call in place of this one. */ instead?(url: URL): string | undefined;
  /** Every IP address of a host. */ find?(host: string): Promise<string[]>; open?(ip: string, port: number): Socket; ca?: string;
  wait?(ms: number): Promise<void>;
}
const outside = (): Outside => (globalThis as unknown as { __frondsightOutside?: Outside }).__frondsightOutside ?? {};
/** CALL_INSTEAD, for trying out a whole install with made-up services: https://api.example.com=http://127.0.0.1:4000, with commas between several. */
export function insteadOf(url: URL): URL {
  const pairs = (process.env.CALL_INSTEAD ?? "").split(",").map(pair => pair.trim().split("="));
  const other = outside().instead?.(url) ?? pairs.find(([from]) => from === url.origin)?.[1];
  return other ? new URL(`${other.replace(/\/$/, "")}${url.pathname}${url.search}`) : url;
}

const CONNECT = 4_000;
/** The IP addresses of a host, once every one of them is known to be on the internet, and not this server. */
export async function publicAddresses(host: string): Promise<string[]> {
  const found = await addressesOf(host, outside().find);
  if (typeof found === "string") throw new OutsideProblem(found);
  return found;
}
/**
 * On an install of one's own only an admin may name an address in the own network. What anybody else names is asked with `guard`,
 * or is looked at here first where the call goes over https and follows nothing. This is what they hear.
 */
export const INSIDE = "This address leads into your own network. Ask an admin to add it.";
export async function onlyOutside(host: string): Promise<void> {
  try { await publicAddresses(host); } catch (error) { throw error instanceof OutsideProblem && error.why === "private" ? new Error(INSIDE) : error; }
}

/** What went wrong, from the many words that the network has for it. */
function problemOf(error: unknown): OutsideProblem {
  if (error instanceof OutsideProblem) return error;
  const cause = (error as Error)?.cause ?? error, text = `${(cause as { code?: string })?.code ?? ""} ${(cause as Error)?.name ?? ""} ${(cause as Error)?.message ?? ""}`;
  if (/CERT|certificate|SELF_SIGNED|UNABLE_TO|altname/i.test(text)) return new OutsideProblem("certificate");
  if (/ENOTFOUND|EAI_AGAIN|ENODATA/.test(text)) return new OutsideProblem("unknown");
  return new OutsideProblem(/Timeout|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL/i.test(text) ? "silent" : "strange");
}
/** Waits for a socket to do something, and lets go of it when the time is up. */
const next = (socket: Socket, event: string, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const stop = () => { socket.off(event, done).off("error", failed).off("close", gone); signal.removeEventListener("abort", late); };
  const done = () => { stop(); resolve(); }, failed = (error: unknown) => { stop(); socket.destroy(); reject(error); }, gone = () => failed(new OutsideProblem("strange")), late = () => failed(signal.reason);
  if (signal.aborted) return failed(signal.reason);
  socket.once(event, done).once("error", failed).once("close", gone);
  signal.addEventListener("abort", late, { once: true });
});

/** An encrypted line to one of the addresses that were checked, so a name that leads elsewhere a moment later changes nothing. */
async function lineTo(url: URL, signal: AbortSignal): Promise<TLSSocket> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let failed: unknown = new OutsideProblem("silent");
  for (const ip of await publicAddresses(host)) {
    const socket = (outside().open ?? ((host: string, port: number) => open({ host, port })))(ip, 443), soon = AbortSignal.any([signal, AbortSignal.timeout(CONNECT)]);
    // Without a listener, a connection that breaks while nobody waits for it would stop the whole server.
    socket.on("error", () => {});
    try { await next(socket, "connect", soon); } catch (error) { if (signal.aborted) throw error; failed = error; continue; }
    const line = encrypt({ socket, host, ...(isIP(host) ? {} : { servername: host }), ...(outside().ca ? { ca: outside().ca } : {}) });
    line.on("error", () => {});
    try { await next(line, "secureConnect", signal); return line; } catch (error) { socket.destroy(); throw error; }
  }
  throw failed;
}

const UNPACK: Record<string, () => Readable & NodeJS.WritableStream> = { gzip: createGunzip, "x-gzip": createGunzip, br: createBrotliDecompress, deflate: createInflate };
interface Raw { status: number; headers: Headers; body: AsyncIterable<Uint8Array>; end(): void }
async function guarded(url: URL, { method = "GET", headers, body }: Call, signal: AbortSignal): Promise<Raw> {
  const line = await lineTo(url, signal), end = () => { line.destroy(); };
  const answer = await new Promise<IncomingMessage>((resolve, reject) => {
    const asked = request({ createConnection: () => line, method, path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host, "accept-encoding": "gzip", ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }) }, signal });
    asked.once("response", resolve).on("error", reject).end(body);
  }).catch(error => { end(); throw signal.aborted ? signal.reason : error; });
  const packed = String(answer.headers["content-encoding"] ?? "identity").toLowerCase(), unpack = UNPACK[packed];
  if (!unpack && packed !== "identity") { end(); throw new OutsideProblem("strange"); }
  const stream: Readable = unpack ? answer.pipe(unpack()) as Readable : answer;
  // Both can break after nobody reads them any more.
  answer.on("error", error => { if (stream !== answer) stream.destroy(error); });
  stream.on("error", () => {});
  const all = new Headers();
  for (const [name, value] of Object.entries(answer.headers)) for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) all.append(name, item);
  return { status: answer.statusCode ?? 0, headers: all, body: stream, end };
}
async function plain(url: URL, { method = "GET", headers, body }: Call, signal: AbortSignal): Promise<Raw> {
  const answer = await fetch(url, { method, headers, body, redirect: "manual", signal });
  return { status: answer.status, headers: answer.headers, body: answer.body ?? (async function* () {})(), end: () => { void answer.body?.cancel().catch(() => {}); } };
}

const LEADS_ON = new Set([301, 302, 303, 307, 308]);
/** Where an answer leads, without what may stand behind the "?", because that can hold a secret. */
const plainly = (url: URL) => `${url.origin}${url.pathname}`.slice(0, 200);

async function once(address: string, call: Call): Promise<Answer> {
  const { most = 2_000_000, timeout = 15_000, ours = false, hosts } = call, guard = call.guard ?? hosted(), time = AbortSignal.timeout(timeout), signal = call.signal ? AbortSignal.any([time, call.signal]) : time;
  let headers: Record<string, string> = { "user-agent": `FrondSight/${VERSION}`, ...call.headers };
  try {
    for (let url = readAddress(address, hosts, guard), left = call.follow ?? 0; ; left--) {
      const other = insteadOf(url), answer = await (!ours && guard && other === url ? guarded : plain)(other, { ...call, headers }, signal);
      if (LEADS_ON.has(answer.status)) {
        const to = URL.parse(answer.headers.get("location") ?? "", url);
        answer.end();
        if (!to) throw new OutsideProblem("strange");
        if (left <= 0 || (call.method ?? "GET") !== "GET") throw new OutsideProblem("elsewhere", `This address leads on to ${plainly(to)}. Give that one instead.`);
        // A key is meant for the one that it was given to.
        if (to.origin !== url.origin) headers = { "user-agent": headers["user-agent"], ...(headers.accept ? { accept: headers.accept } : {}) };
        url = readAddress(to.href, hosts, guard);
        continue;
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for await (const chunk of answer.body) {
          if ((size += chunk.length) <= most) { chunks.push(chunk); continue; }
          if (!call.cut) throw new OutsideProblem("large");
          chunks.push(chunk.subarray(0, chunk.length - (size - most))); break;
        }
      } finally { answer.end(); }
      const body = Buffer.concat(chunks), text = () => body.toString("utf8");
      return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, headers: answer.headers, body, address: url.href, text, json: () => { try { return JSON.parse(text()); } catch { throw new OutsideProblem("strange"); } } };
    }
  } catch (error) { if (call.signal?.aborted) throw call.signal.reason; throw time.aborted ? new OutsideProblem("silent") : problemOf(error); }
}

/** Whether a host is one of these. `*.example.com` is every host below example.com, and not example.com itself. */
const isOneOf = (host: string, hosts: readonly string[]) => hosts.some(name => (name.startsWith("*.") ? host.endsWith(name.slice(1)) && host.length > name.length - 1 : host === name));
/** An address that can be called, or an `OutsideProblem` that says what is wrong with it. A name and a password in it would end up in logs. */
export function readAddress(address: string, hosts?: readonly string[], guard = hosted()): URL {
  const url = URL.parse(address.trim());
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || address.length > 2_000) throw new OutsideProblem("address");
  if (hosts && (url.protocol !== "https:" || !isOneOf(url.hostname, hosts))) throw new OutsideProblem("other");
  // With many customers nobody looks around on other machines through this server.
  if (guard && insteadOf(url) === url) {
    if (url.protocol !== "https:") throw new OutsideProblem("address");
    if (url.port) throw new OutsideProblem("address", `Leave out the :${url.port}. Only the usual port of https can be called.`);
  }
  return url;
}

/** How long the other side wants us to wait, in milliseconds. It can say so in seconds, or name the time. */
export function askedToWait(headers: Headers, now = Date.now()): number | undefined {
  const said = headers.get("retry-after")?.trim();
  if (!said) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(said) ? Number(said) * 1000 : Date.parse(said) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}
const LONGEST = 60_000, pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms), stop = () => { clearTimeout(timer); reject(signal!.reason); };
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
});

/**
 * Calls an address and gives the answer, whatever its status is. It throws an `OutsideProblem` when there was none. With
 * `tries` it asks again after a while when the other side was busy (429), broken (5xx) or silent, and gives the last answer.
 */
export async function callOut(address: string, call: Call = {}): Promise<Answer> {
  const tries = Math.max(1, call.tries ?? 1);
  for (let attempt = 1; ; attempt++) {
    let asked: number | undefined;
    try {
      const answer = await once(address, call);
      if (attempt >= tries || (answer.status !== 429 && answer.status < 500)) return answer;
      asked = askedToWait(answer.headers);
      // Whoever wants a longer pause than this gets it from the next round, not from a program that stands still.
      if (asked !== undefined && asked > LONGEST) return answer;
    } catch (error) {
      if (attempt >= tries || !(error instanceof OutsideProblem) || !["silent", "strange"].includes(error.why)) throw error;
    }
    const ms = asked ?? 500 * 2 ** attempt * (.75 + Math.random() / 2);
    await (outside().wait?.(ms) ?? pause(ms, call.signal));
  }
}
