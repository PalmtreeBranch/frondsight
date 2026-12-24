import { createSocket } from "node:dgram";
import type { AddressInfo } from "node:net";

/** Lines of the DNS by name and type, such as { "example.com": { NS: ["ns.example.com"], TXT: ["v=spf1 ~all"] } }. "*.example.com" stands for every name that is not there. */
export type Lines = Record<string, Partial<Record<"A" | "AAAA" | "CNAME" | "TXT" | "NS" | "MX" | "CAA", string[]>>>;
export interface NameServer { lines: Lines; /** What was asked, such as "A stats.example.com". */ asked: string[]; /** Says nothing at all. */ silent: boolean; port: number; close(): Promise<void> }
const TYPES = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28, CAA: 257 } as const;
const name = (text: string) => Buffer.concat([...text.split(".").filter(Boolean).map(part => Buffer.from([part.length, ...Buffer.from(part)])), Buffer.from([0])]), short = (number: number) => Buffer.from([number >> 8, number & 255]);
const pieces = (text: string) => Buffer.concat((text.match(/.{1,255}/gs) ?? [""]).map(part => Buffer.from([part.length, ...Buffer.from(part)])));
const WRITE: Record<keyof typeof TYPES, (value: string) => Buffer> = {
  A: value => Buffer.from(value.split(".").map(Number)), NS: name, CNAME: name, TXT: pieces, MX: value => Buffer.concat([short(10), name(value)]),
  AAAA: value => { const [head, tail = ""] = value.split("::"), parts = (text: string) => text.split(":").filter(Boolean).map(part => parseInt(part, 16)), start = parts(head), end = parts(tail); return Buffer.concat([...start, ...Array(8 - start.length - end.length).fill(0), ...end].map(short)); },
  // 0 issue "ca.example"
  CAA: value => { const [, flags, tag, text] = /^(\d+) (\w+) "(.*)"$/.exec(value)!; return Buffer.concat([Buffer.from([Number(flags), tag.length]), Buffer.from(tag), Buffer.from(text)]); },
};
/** A name server on this computer for all names at once. As a real one, it knows a name that has nothing but names below it. */
export async function openNames(lines: Lines, port = 0): Promise<NameServer> {
  const socket = createSocket("udp4");
  socket.on("message", (message, from) => {
    if (server.silent) return;
    const parts: string[] = []; let at = 12;
    for (; message[at]; at += message[at] + 1) parts.push(message.toString("latin1", at + 1, at + 1 + message[at]).toLowerCase());
    const asked = parts.join("."), type = message.readUInt16BE(at + 1), kind = (Object.keys(TYPES) as (keyof typeof TYPES)[]).find(key => TYPES[key] === type), question = message.subarray(12, at + 5);
    server.asked.push(`${kind} ${asked}`);
    const wild = Object.keys(server.lines).find(key => key.startsWith("*.") && asked.endsWith(key.slice(1))), there = server.lines[asked] ?? (Object.keys(server.lines).some(key => key.endsWith(`.${asked}`)) ? {} : wild ? server.lines[wild] : undefined);
    const found = [...(there?.[kind!] ?? []).map(value => [kind!, value] as const), ...(there?.CNAME && kind !== "CNAME" ? there.CNAME.map(value => ["CNAME", value] as const) : [])];
    const answers = found.map(([key, value]) => { const data = WRITE[key](value); return Buffer.concat([Buffer.from([0xc0, 12]), short(TYPES[key]), short(1), Buffer.from([0, 0, 0, 60]), short(data.length), data]); });
    socket.send(Buffer.concat([message.subarray(0, 2), short(0x8580 | (there ? 0 : 3)), short(1), short(answers.length), short(0), short(0), question, ...answers]), from.port, from.address);
  });
  await new Promise<void>(resolve => socket.bind(port, "127.0.0.1", resolve));
  const server: NameServer = { lines, asked: [], silent: false, port: (socket.address() as AddressInfo).port, close: () => new Promise(resolve => { socket.close(() => resolve()); }) };
  return server;
}
