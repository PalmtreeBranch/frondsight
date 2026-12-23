import { createSocket, type Socket } from "node:dgram";
import type { AddressInfo } from "node:net";
import { isIPv6 } from "node:net";

/** A name server on this machine that knows what a test tells it. `answer` gives null for "say nothing at all", and a number for a code such as 2 (broken) or 3 (no such name). */
export interface Question { name: string; type: "A" | "AAAA" | "PTR" | string }
export type Answer = string[] | number | null;
const TYPES: Record<number, string> = { 1: "A", 12: "PTR", 28: "AAAA" };
const nameIn = (packet: Buffer, at: number) => { const parts: string[] = []; for (let size = packet[at]; size; size = packet[at]) { parts.push(packet.toString("latin1", at + 1, at + 1 + size)); at += size + 1; } return { name: parts.join("."), end: at + 1 }; };
const nameOut = (name: string) => Buffer.concat([...name.split(".").map(part => Buffer.concat([Buffer.from([part.length]), Buffer.from(part, "latin1")])), Buffer.from([0])]);
const whole = (ip: string) => { const [head, tail] = ip.split("::"), left = head ? head.split(":") : [], right = tail ? tail.split(":") : []; return ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left; };
const dataOf = (type: string, value: string) => (type === "PTR" ? nameOut(value) : isIPv6(value) ? Buffer.from(whole(value).map(group => group.padStart(4, "0")).join(""), "hex") : Buffer.from(value.split(".").map(Number)));

export async function nameServer(answer: (question: Question) => Answer | Promise<Answer>): Promise<{ address: string; asked: Question[]; /** The most that waited for an answer at the same moment. */ most: () => number; stop: () => Promise<void> }> {
  const socket: Socket = createSocket("udp4"), asked: Question[] = [];
  let open = 0, most = 0;
  socket.on("message", async (packet, from) => {
    const { name, end } = nameIn(packet, 12), number = packet.readUInt16BE(end), question = { name: name.toLowerCase(), type: TYPES[number] ?? String(number) };
    asked.push(question);
    most = Math.max(most, ++open);
    const found = await answer(question);
    open--;
    if (found === null) return;
    const rows = typeof found === "number" ? [] : found, head = Buffer.alloc(12);
    packet.copy(head, 0, 0, 2); head.writeUInt16BE(0x8180 | (typeof found === "number" ? found : 0), 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(rows.length, 6);
    const body = rows.map(row => { const data = dataOf(question.type, row), record = Buffer.alloc(12); record.writeUInt16BE(0xc00c, 0); record.writeUInt16BE(number, 2); record.writeUInt16BE(1, 4); record.writeUInt32BE(60, 6); record.writeUInt16BE(data.length, 10); return Buffer.concat([record, data]); });
    socket.send(Buffer.concat([head, packet.subarray(12, end + 4), ...body]), from.port, from.address, () => {});
  });
  await new Promise<void>(done => { socket.bind(0, "127.0.0.1", done); });
  return { address: `127.0.0.1:${(socket.address() as AddressInfo).port}`, asked, most: () => most, stop: () => new Promise(done => { socket.close(() => done()); }) };
}
/** The question that a reverse lookup asks. */
export const reverseOf = (ip: string) => (isIPv6(ip) ? `${whole(ip).map(group => group.padStart(4, "0")).join("").split("").reverse().join(".")}.ip6.arpa` : `${ip.split(".").reverse().join(".")}.in-addr.arpa`);
