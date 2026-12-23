/** Databases that somebody else runs, for tests: real ones behind an encrypted front, and ones that lie. None of it needs the internet. */
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { connect, createServer, isIP, type AddressInfo, type Server, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import type { Network } from "../lib/sync/guard.ts";

/* Certificates */

const der = (tag: number, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts), n = body.length; return Buffer.concat([Buffer.from([tag, ...(n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255])]), body]); };
const oid = (...numbers: number[]) => der(6, Buffer.from([numbers[0] * 40 + numbers[1], ...numbers.slice(2).flatMap(number => { const bytes = [number & 127]; for (let rest = number >> 7; rest; rest >>= 7) bytes.unshift((rest & 127) | 128); return bytes; })]));
const named = (name: string) => der(0x30, der(0x31, der(0x30, oid(2, 5, 4, 3), der(0x0c, Buffer.from(name))))), time = (at: Date) => der(0x17, Buffer.from(`${at.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`)), ECDSA = der(0x30, oid(1, 2, 840, 10045, 4, 3, 2));
const pem = (body: Buffer) => `-----BEGIN CERTIFICATE-----\n${body.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
export interface Certificate { cert: string; key: string; signer: KeyObject; name: string }
/** For these names, signed by itself or by another one. */
export function certificate(names: string[], { by, days = 30, authority = false }: { by?: Certificate; days?: number; authority?: boolean } = {}): Certificate {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), day = 86_400_000, name = names[0];
  const others = der(0x30, ...names.map(name => (isIP(name) ? der(0x87, Buffer.from(name.split(".").map(Number))) : der(0x82, Buffer.from(name)))));
  const extensions = [der(0x30, oid(2, 5, 29, 17), der(4, others)), ...(authority ? [der(0x30, oid(2, 5, 29, 19), der(1, Buffer.from([255])), der(4, der(0x30, der(1, Buffer.from([255])))))] : [])];
  const body = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1, ...Buffer.from(String(Math.random()).slice(2, 10))])), ECDSA, named(by?.name ?? name), der(0x30, time(new Date(Date.now() - 60 * day)), time(new Date(Date.now() + days * day))), named(name), publicKey.export({ type: "spki", format: "der" }), der(0xa3, der(0x30, ...extensions)));
  return { cert: pem(der(0x30, body, ECDSA, der(3, Buffer.from([0]), sign("sha256", body, by?.signer ?? privateKey)))), key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), signer: privateKey, name };
}
export const SELF_SIGNED = certificate(["db.example.com"]);

/* The way there */

const holder = globalThis as unknown as { __frondsightNetwork?: Partial<Network> };
const servers: Server[] = [];
/** Lets names and public addresses lead to servers of this test. A name can lead to something else every time it is asked for. */
export function network(names: Record<string, string[] | (() => string[])>, places: Record<string, number>): { asked: string[]; opened: string[] } {
  const seen = { asked: [] as string[], opened: [] as string[] };
  holder.__frondsightNetwork = {
    find: async host => { seen.asked.push(host); const found = names[host]; if (!found) throw new Error(`Nobody told this test where ${host} is.`); return typeof found === "function" ? found() : found; },
    open: (ip, port) => { seen.opened.push(`${ip} ${port}`); return connect({ host: "127.0.0.1", port: places[`${ip} ${port}`] ?? places[ip] ?? 1 }); },
  };
  return seen;
}
/** One database at db.example.com. */
export const at = (port: number) => network({ "db.example.com": ["8.8.8.8"] }, { "8.8.8.8": port });
export async function leave() { delete holder.__frondsightNetwork; await Promise.all(servers.splice(0).map(server => new Promise(done => server.close(done)))); }

/** Listens somewhere on this machine, and drops every connection when the test is over. */
export async function listen(serve: (socket: Socket) => void): Promise<number> {
  const open = new Set<Socket>(), server = createServer(socket => { open.add(socket); socket.on("error", () => {}).on("close", () => open.delete(socket)); serve(socket); }), close = server.close.bind(server);
  server.close = done => { for (const socket of open) socket.destroy(); return close(done); };
  servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

const answered = (socket: Socket, use: (data: Buffer) => void) => socket.once("data", use);
/** Says yes to encryption, and then goes on over the encrypted line. */
export const encrypted = (use: (line: TLSSocket, socket: Socket) => void, { cert, key }: Pick<Certificate, "cert" | "key"> = SELF_SIGNED, versions: { minVersion?: "TLSv1.2" | "TLSv1.3"; maxVersion?: "TLSv1.1" | "TLSv1.2" | "TLSv1.3" } = {}) => listen(socket => answered(socket, () => {
  const line = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ cert, key, ...versions }) });
  line.on("error", () => {});
  use(line, socket);
  socket.write("S");
}));
/** The Postgres of this machine, as a provider would run it: encrypted, and with a certificate of its own. */
export const front = (certificate?: Certificate) => {
  const { hostname, port } = new URL(process.env.TEST_DATABASE_URL!);
  return encrypted(line => { const inside = connect({ host: hostname, port: Number(port || 5432) }); inside.on("error", () => line.destroy()).on("close", () => line.destroy()); line.on("close", () => inside.destroy()); line.pipe(inside); inside.pipe(line); }, certificate);
};

/* What a server says */

export const say = (kind: string, ...parts: (Buffer | string)[]) => { const body = Buffer.concat(parts.map(part => (typeof part === "string" ? Buffer.from(part, "latin1") : part))), head = Buffer.alloc(5); head.write(kind, "latin1"); head.writeUInt32BE(body.length + 4, 1); return Buffer.concat([head, body]); };
export const int32 = (value: number) => { const buffer = Buffer.alloc(4); buffer.writeInt32BE(value); return buffer; };
export const int16 = (value: number) => { const buffer = Buffer.alloc(2); buffer.writeInt16BE(value); return buffer; };
export const signIn = (step: number, ...rest: (Buffer | string)[]) => say("R", int32(step), ...rest);
export const READY = say("Z", "I"), WELCOME = Buffer.concat([signIn(0), say("S", "server_version\x0016\0"), say("K", int32(1), int32(2)), READY]);
export const columns = (...names: string[]) => say("T", int16(names.length), ...names.flatMap(name => [`${name}\0`, Buffer.alloc(4), Buffer.alloc(2), int32(25), int16(-1), int32(-1), int16(0)]));
export const row = (...values: (string | null)[]) => say("D", int16(values.length), ...values.flatMap(value => (value === null ? [int32(-1)] : [int32(Buffer.byteLength(value)), Buffer.from(value)])));
export const done = (tag = "SELECT 1") => say("C", `${tag}\0`);
export const failure = (code: string, text: string, ...more: string[]) => say("E", `SERROR\0C${code}\0M${text}\0${more.map(part => `${part}\0`).join("")}\0`);

/** What the driver asked, with the kind of the message in front, such as "Qselect 1". */
export function questions(line: { on(event: "data", use: (chunk: Buffer) => void): unknown }, use: (question: string, startup: Record<string, string> | undefined) => void) {
  let held = Buffer.alloc(0), begun = false;
  line.on("data", chunk => {
    held = Buffer.concat([held, chunk]);
    for (;;) {
      const from = begun ? 1 : 0, length = held.length >= from + 4 ? held.readUInt32BE(from) + from : Infinity;
      if (held.length < length) return;
      const message = held.subarray(0, length);
      held = held.subarray(length);
      if (begun) use(message[0] === 0 ? "" : String.fromCharCode(message[0]) + message.subarray(5).toString("utf8").replace(/\0+$/, ""), undefined);
      else { begun = true; const parts = message.subarray(8).toString("utf8").split("\0"); use("startup", Object.fromEntries(parts.flatMap((part, i) => (i % 2 || !part ? [] : [[part, parts[i + 1]]])))); }
    }
  });
}
/** A server that lets everybody in, and answers every question with the same, or by what was asked. */
export const liar = (answer: Buffer | ((line: TLSSocket, question: string) => void), { welcome = WELCOME, certificate }: { welcome?: Buffer; certificate?: Certificate } = {}) => encrypted(line => {
  let asked = "";
  questions(line, question => {
    if (question === "startup") line.write(welcome);
    else if (/^Q(begin|commit|rollback)/.test(question)) line.write(Buffer.concat([...(question.includes(";") ? [done("BEGIN"), done("SET")] : [done("COMMIT")]), READY]));
    // A question with values comes in several messages. The first one has its text, and the last one asks for the answer.
    else if (question.startsWith("P")) asked = question;
    else if (/^[QS]/.test(question)) { if (typeof answer === "function") answer(line, question === "S" ? asked : question); else line.write(answer); }
  });
}, certificate);
