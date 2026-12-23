/**
 * What stands between this server and a database that somebody else runs: where a connection may lead, that nobody can read
 * along, and what may come back. The driver trusts whoever answers. One message that lies about its length, or that never
 * ends, stops the whole process, and a hundred gigabytes of rows fill its memory. So it only gets to see what was looked
 * through here, and nothing at all in the clear.
 */
import { Resolver } from "node:dns/promises";
import { connect as open, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { Duplex } from "node:stream";
import { connect as encrypt, type TLSSocket } from "node:tls";
import { isPublicAddress, plainAddress } from "../core/public-address.ts";
import { outgoingIp } from "../operator.ts";
import type { Address } from "./address.ts";
import { Fault, faultOf, knownIn } from "./faults.ts";

/** Milliseconds for finding the host, for one of its addresses to answer, and for everything up to an encrypted connection. */
const LOOK_UP = 5_000, ONE = 4_000, ALL = 12_000;

/** How this server reaches others. Tests put their own on `globalThis`, so they need no internet. What it finds is checked all the same. */
export interface Network { /** Every IP address of a host. */ find(host: string): Promise<string[]>; open(ip: string, port: number): Socket }
async function find(host: string): Promise<string[]> {
  // Not the resolver of the system: that one works on four threads, and four slow names would hold up every sign-in.
  const resolver = new Resolver({ timeout: 2_000, tries: 2 }), timer = setTimeout(() => resolver.cancel(), LOOK_UP);
  const answers = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  clearTimeout(timer);
  const found = answers.flatMap(answer => (answer.status === "fulfilled" ? answer.value : []));
  if (!found.length) throw new Fault(answers.every(answer => answer.status === "rejected" && /^(ENOTFOUND|ENODATA|EBADNAME)$/.test(answer.reason?.code)) ? "unknown" : "lookup");
  return found;
}
const network = (): Network => ({ find, open: (host, port) => open({ host, port }), ...(globalThis as unknown as { __frondsightNetwork?: Partial<Network> }).__frondsightNetwork });

/** The IP addresses of a host, once every one of them is known to be on the internet, and not this server. */
async function publicAddresses(host: string): Promise<string[]> {
  const found = isIP(host) ? [host] : await network().find(host), own = new Set([...Object.values(networkInterfaces()).flatMap(cards => (cards ?? []).map(card => card.address)), outgoingIp() ?? ""].map(plainAddress));
  if (!found.length || !found.every(ip => isPublicAddress(ip) && !own.has(plainAddress(ip)))) throw new Fault("private");
  return [...new Set(found)].sort((a, b) => isIP(a) - isIP(b)).slice(0, 4);
}

/** Waits for a socket to do something. Its errors, its end and the end of the time come out as a Fault. */
const next = <T>(socket: Socket, event: string, until: number): Promise<T> => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); socket.off(event, done).off("error", failed).off("close", gone); };
  const done = (value: T) => { stop(); resolve(value); }, failed = (error: unknown) => { stop(); reject(faultOf(error)); }, gone = () => failed(new Fault("silent"));
  const timer = setTimeout(gone, Math.max(0, until - Date.now()));
  socket.once(event, done).once("error", failed).once("close", gone);
});

const ASK_FOR_TLS = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
async function encrypted(socket: Socket, { host, sslmode }: Address, until: number): Promise<TLSSocket> {
  socket.write(ASK_FOR_TLS);
  const answer = (await next<Buffer>(socket, "data", until)).toString("latin1");
  if (answer !== "S") throw new Fault(answer === "N" ? "plain" : "strange");
  // Whether the certificate is good comes out of the same handshake, so there is no need for a second try without the check.
  const line = encrypt({ socket, host, ...(isIP(host) ? {} : { servername: host }), rejectUnauthorized: false });
  line.on("error", () => {});
  try { await next(line, "secureConnect", until); } catch (error) { line.destroy(); throw faultOf(error).code === "silent" ? error : new Fault("tls"); }
  const wrong = line.authorized ? "" : String(line.authorizationError);
  if (wrong && (sslmode === "verify-full" || (sslmode === "verify-ca" && wrong !== "ERR_TLS_CERT_ALTNAME_INVALID"))) { line.destroy(); throw new Fault("certificate"); }
  return line;
}

/** Connects to one of the addresses that were checked, so a name that leads elsewhere a moment later changes nothing. */
export async function reach(address: Address): Promise<Guard> {
  const ips = await publicAddresses(address.host), until = Date.now() + ALL;
  let failed = new Fault("silent");
  for (const ip of ips) {
    const socket = network().open(ip, address.port);
    // Without a listener, a connection that breaks while nobody waits for it would stop the whole server.
    socket.on("error", () => {});
    try {
      await next(socket, "connect", Math.min(until, Date.now() + ONE));
      socket.setNoDelay(true);
    } catch (error) { socket.destroy(); failed = faultOf(error); continue; }
    try { return new Guard(await encrypted(socket, address, until), socket, address.binding); } catch (error) { socket.destroy(); throw error; }
  }
  throw failed.code === "silent" && ips.every(ip => isIP(plainAddress(ip) ?? "") === 6) ? new Fault("ipv6") : failed;
}

/** What may come before the other side has let us in, as the answer to one question, and altogether. A row counts for more than its bytes, because an empty one takes up room as well. */
const SIGN_IN = 2_000_000, ANSWER = 32_000_000, ALTOGETHER = 200_000_000, ROW = 60, CELL = 16, OTHER = 1_000;
/** Texts are asked for in short, and an id or a list of columns never gets near this. */
const LONGEST = 65_536, MOST_COLUMNS = 1_664;
const strange = () => new Fault("strange");

/** The connection as the driver sees it. Only whole messages go through, and only those that say what they should. */
export class Guard extends Duplex {
  private readonly line: TLSSocket;
  private readonly socket: Socket;
  private readonly binding: Address["binding"];
  private readonly watch: NodeJS.Timeout;
  private left = SIGN_IN;
  /** How much had come before this question. */
  private before = 0;
  /** The beginning of a message, and how long it has to be before it can be looked at. */
  private held: Buffer[] = [];
  private size = 0;
  private wanted = 5;
  /** The last step of signing in, by its number in the protocol. */
  private step = -1;
  private ready = false;
  /** How many columns the rows have that come now. */
  private columns = -1;

  constructor(line: TLSSocket, socket: Socket, binding: Address["binding"]) {
    super({ allowHalfOpen: false });
    this.line = line; this.socket = socket; this.binding = binding;
    line.on("error", error => this.destroy(faultOf(error))).on("close", () => this.destroy(this.writableEnded ? undefined : new Fault(this.ready ? "cut" : "silent")));
    // The wrapping around the data counts too, or somebody could send nothing else and keep this server busy with it.
    this.watch = setInterval(() => { if (this.received - this.before > 2 * (this.ready ? ANSWER : SIGN_IN)) this.destroy(new Fault("much")); }, 1_000).unref();
  }

  /** Every byte that came, with what it was wrapped in. */
  get received() { return this.socket.bytesRead; }
  /** Whether one more long answer could be too much. */
  get low() { return this.received > ALTOGETHER - ANSWER; }
  /** Has to be said before every question. */
  ask() { this.before = this.received; this.left = Math.min(ANSWER, ALTOGETHER - this.before); this.columns = -1; }

  /** The driver believes that it opens this itself, and listens from now on. */
  connect() {
    process.nextTick(() => {
      if (this.destroyed) return;
      // The driver works on a message right here, so whatever still trips it ends this connection and nothing else.
      this.line.on("data", (chunk: Buffer) => { try { this.sift(chunk); } catch (error) { this.destroy(faultOf(error)); } });
      this.emit("connect");
    });
    return this;
  }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { this.line.ref(); return this; }
  unref() { this.line.unref(); return this; }
  getPeerCertificate() { return this.line.getPeerCertificate(); }
  override _read() { /* What comes is handed on at once. */ }
  override _write(chunk: Buffer, _: BufferEncoding, done: (error?: Error | null) => void) { this.line.write(chunk, done); }
  override _final(done: (error?: Error | null) => void) { this.line.end(() => done()); }
  override _destroy(error: Error | null, done: (error?: Error | null) => void) { clearInterval(this.watch); this.held = []; this.line.destroy(); this.socket.destroy(); done(error); }

  private spend(amount: number) { if ((this.left -= amount) < 0) throw new Fault(this.ready ? "much" : "strange"); }
  private sift(chunk: Buffer) {
    // One that was cut a moment ago can still have something to say.
    if (this.destroyed) return;
    this.spend(chunk.length);
    this.held.push(chunk);
    if ((this.size += chunk.length) < this.wanted) return;
    const data = this.held.length > 1 ? Buffer.concat(this.held) : chunk, passed: Buffer[] = [];
    let at = 0;
    for (this.wanted = 5; data.length - at >= 5;) {
      const length = 1 + data.readUInt32BE(at + 1), here = data.length - at;
      if (length < 5) throw strange();
      if (length > here) { if (length - here > this.left) this.spend(length); this.wanted = length; break; }
      const message = this.check(data.subarray(at, at + length));
      if (message) passed.push(message);
      at += length;
    }
    this.held = at < data.length ? [data.subarray(at)] : []; this.size = data.length - at;
    // Not through the buffer of a stream, which would hand it on when nobody here can catch what goes wrong.
    if (passed.length) this.emit("data", passed.length > 1 ? Buffer.concat(passed) : passed[0]);
  }

  /** The message as the driver may see it, or nothing. */
  private check(message: Buffer): Buffer | undefined {
    const kind = String.fromCharCode(message[0]), body = message.subarray(5);
    if (kind === "D" && this.ready) return this.row(message, body);
    this.spend(OTHER);
    // Notices, settings of the session and the like. Nobody here needs them.
    if ("NSAK3".includes(kind)) return undefined;
    if (kind === "E") return wordless(body);
    if (kind === "R" && !this.ready) return this.signIn(message);
    if (kind === "Z" && body.length === 1 && (this.ready || this.step === 0)) { this.ready = true; return message; }
    if (this.ready && ((kind === "T" && this.describes(body)) || (kind === "C" && body.length <= 200 && body.at(-1) === 0) || ("12nI".includes(kind) && !body.length))) return message;
    throw strange();
  }
  /** What the columns are called comes once in an answer, and before its rows. */
  private describes(body: Buffer): boolean {
    const count = body.length < 2 ? Infinity : body.readUInt16BE(0);
    if (count > MOST_COLUMNS || this.columns >= 0) return false;
    let at = 2;
    // A name with a zero at its end, and eighteen bytes. The last two say that it comes as text.
    for (let i = 0; i < count; i++) { const end = body.indexOf(0, at); if (end < 0 || end + 19 > body.length || body.readUInt16BE(end + 17)) return false; at = end + 19; }
    this.columns = count;
    return at === body.length;
  }
  private row(message: Buffer, body: Buffer): Buffer {
    const count = body.length < 2 ? -1 : body.readUInt16BE(0);
    if (count < 0 || count !== this.columns) throw strange();
    this.spend(ROW + CELL * count);
    let at = 2;
    for (let i = 0; i < count; i++) {
      const length = at + 4 > body.length ? -2 : body.readInt32BE(at);
      if (length < -1) throw strange();
      if (length > LONGEST) throw new Fault("much");
      at += 4;
      // No text in Postgres has a zero in it, and here it could not be stored.
      if (length > 0 && (at + length > body.length || body.subarray(at, at + length).includes(0))) throw strange();
      at += Math.max(0, length);
    }
    if (at !== body.length) throw strange();
    return message;
  }
  /** Every step once and in its order. Else one side could make the other work without end, or leave out the part that proves who it is. */
  private signIn(message: Buffer): Buffer {
    const from = this.step, step = message.length < 9 ? -2 : message.readUInt32BE(5), rest = message.subarray(9), must = this.binding === "require";
    this.step = step;
    if (message.length > 10_000) throw strange();
    if (step === 10 && from === -1 && rest.subarray(-2).equals(Buffer.alloc(2))) {
      const ways = rest.toString("latin1").split("\0"), bound = this.binding !== "disable" && ways.includes("SCRAM-SHA-256-PLUS");
      if (must && !bound) throw new Fault("bind");
      if (!bound && !ways.includes("SCRAM-SHA-256")) throw new Fault("sign-in");
      return message;
    }
    if ((step === 11 && from === 10) || (step === 12 && from === 11)) return message;
    if (must && [0, 3, 5].includes(step) && from !== 12) throw new Fault("bind");
    if (from === -1 && ((step === 3 && !rest.length) || (step === 5 && rest.length === 4))) return message;
    if (step === 0 && !rest.length && [-1, 3, 5, 12].includes(from)) return message;
    throw [2, 6, 7, 8, 9].includes(step) ? new Fault("sign-in") : strange();
  }
}

/** An error with its code, and without what the other side wrote. */
function wordless(body: Buffer): Buffer {
  const said: Record<string, string> = {};
  for (let at = 0; body[at];) {
    const end = body.indexOf(0, at + 1);
    if (end < 0) throw strange();
    said[String.fromCharCode(body[at])] ??= body.toString("utf8", at + 1, Math.min(end, at + 500));
    at = end + 1;
  }
  const text = Buffer.from(`SERROR\0C${/^[0-9A-Z]{5}$/.test(said.C ?? "") ? said.C : "XX000"}\0M${knownIn(said.M ?? "")}\0\0`), head = Buffer.from("E\0\0\0\0", "latin1");
  head.writeUInt32BE(text.length + 4, 1);
  return Buffer.concat([head, text]);
}
