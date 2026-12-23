import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { isIPv6 } from "node:net";

/**
 * A name server on this machine, for names that nobody has. It follows aliases as the one of a provider does. Used by the tests,
 * and by whoever wants to see the page of a name in a browser.
 */
export interface Records { a?: string[]; aaaa?: string[]; cname?: string; txt?: string[]; ns?: string[]; /** Such as `["issue", "letsencrypt.org"]`. */ caa?: [tag: string, value: string][]; /** It never answers for this name. */ silent?: true }

const TYPES = { a: 1, ns: 2, cname: 5, txt: 16, aaaa: 28, caa: 257 };
const name = (text: string) => Buffer.concat([...text.split(".").filter(Boolean).map(part => Buffer.concat([Buffer.from([part.length]), Buffer.from(part, "latin1")])), Buffer.from([0])]);
const groups = (ip: string) => { const [head, tail] = ip.split("::"), left = head ? head.split(":") : [], right = tail ? tail.split(":") : []; return tail === undefined ? left : [...left, ...Array.from({ length: 8 - left.length - right.length }, () => "0"), ...right]; };
const address = (ip: string) => Buffer.from(isIPv6(ip) ? groups(ip).flatMap(group => { const value = parseInt(group, 16); return [value >> 8, value & 255]; }) : ip.split(".").map(Number));
const text = (value: string) => Buffer.concat((value.match(/[\s\S]{1,255}/g) ?? [""]).map(part => Buffer.concat([Buffer.from([part.length]), Buffer.from(part, "latin1")])));

export class NameServer {
  private readonly socket: Socket = createSocket("udp4");
  private readonly records = new Map<string, Records>();
  /** What was asked, such as "cname stats.example.com". */
  readonly asked: string[] = [];
  port = 0;

  static async open(records: Record<string, Records> = {}, port = 0): Promise<NameServer> {
    const server = new NameServer();
    for (const [of, what] of Object.entries(records)) server.set(of, what);
    server.socket.on("message", (message, from) => server.answer(message, from));
    await new Promise<void>((resolve, reject) => { server.socket.once("error", reject).bind(port, "127.0.0.1", resolve); });
    server.port = server.socket.address().port;
    return server;
  }
  get address() { return `127.0.0.1:${this.port}`; }
  /** Takes the place of what it knew about this name. Without records, there is no such name. */
  set(of: string, records?: Records) { if (records) this.records.set(of.toLowerCase(), records); else this.records.delete(of.toLowerCase()); }
  private knows = (of: string) => [...this.records.keys()].some(one => one === of || one.endsWith(`.${of}`));
  /** What is there for a name. Without records of its own that is what stands for all names (*) of the closest one above it that is there. */
  private find(of: string): Records | undefined {
    if (this.knows(of)) return this.records.get(of);
    for (let at = of.indexOf("."); at > 0; at = of.indexOf(".", at + 1)) { const above = of.slice(at + 1); if (this.knows(above)) return this.records.get(`*.${above}`); }
  }
  /** Knows nothing any more. */
  forget() { this.records.clear(); this.asked.length = 0; }
  close = () => new Promise<void>(resolve => { this.socket.close(() => resolve()); });

  private answer(message: Buffer, from: RemoteInfo) {
    const labels: string[] = [];
    let at = 12;
    for (let length = message[at]; length; length = message[at]) { labels.push(message.toString("latin1", at + 1, at + 1 + length)); at += length + 1; }
    const wanted = message.readUInt16BE(at + 1), kind = (Object.keys(TYPES) as (keyof typeof TYPES)[]).find(one => TYPES[one] === wanted), question = message.subarray(12, at + 5), found: Buffer[] = [];
    let owner = labels.join(".").toLowerCase();
    this.asked.push(`${kind ?? wanted} ${owner}`);
    const add = (type: number, data: Buffer) => { const head = Buffer.alloc(10); head.writeUInt16BE(type, 0); head.writeUInt16BE(1, 2); head.writeUInt32BE(1, 4); head.writeUInt16BE(data.length, 8); found.push(Buffer.concat([name(owner), head, data])); };
    for (let hops = 0; hops < 8; hops++) {
      const has = this.find(owner);
      if (has?.silent) return;
      if (has?.cname && kind !== "cname") { add(TYPES.cname, name(has.cname)); owner = has.cname.toLowerCase().replace(/\.$/, ""); continue; }
      if (kind === "cname" && has?.cname) add(TYPES.cname, name(has.cname));
      if (kind === "a" || kind === "aaaa") for (const ip of has?.[kind] ?? []) add(TYPES[kind], address(ip));
      if (kind === "ns") for (const host of has?.ns ?? []) add(TYPES.ns, name(host));
      if (kind === "txt") for (const value of has?.txt ?? []) add(TYPES.txt, text(value));
      if (kind === "caa") for (const [tag, value] of has?.caa ?? []) add(TYPES.caa, Buffer.concat([Buffer.from([0, tag.length]), Buffer.from(tag + value, "latin1")]));
      break;
    }
    const known = this.knows(owner) || !!this.find(owner), head = Buffer.alloc(12);
    message.copy(head, 0, 0, 2); head.writeUInt16BE(0x8580 | (known ? 0 : 3), 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(found.length, 6);
    this.socket.send(Buffer.concat([head, question, ...found]), from.port, from.address);
  }
}
