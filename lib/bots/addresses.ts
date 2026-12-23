import { isIP } from "node:net";
import { plainAddress } from "../core/public-address.ts";
import type { Fetched } from "./data.ts";

/** Lists of addresses, as makers of bots publish them: reading one, and finding an address among thousands of blocks. */

/** The widest block that a list may name. Beyond that it is a mistake, or it would prove everybody. And more blocks than any maker has. */
const WIDEST = { 4: 12, 6: 24 } as const, MOST = 50_000;
/** An address as a server or a proxy writes it into its log: some add the port, some put an IPv4 address into an IPv6 one. */
export const addressIn = (text: string | null | undefined): string | undefined => (text ? plainAddress(text.trim().slice(0, 100).replace(/^\[([^\]]+)\](?::\d+)?$/, "$1").replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1")) : undefined);

/** One block in one way to write it, such as 192.0.2.0/24. Undefined for anything that is none, or far too wide. */
function blockOf(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const [ip, bits, more] = text.split("/"), plain = plainAddress(ip), version = isIP(plain ?? "") as 0 | 4 | 6, longest = version === 4 ? 32 : 128;
  if (!plain || !version || more !== undefined || (bits !== undefined && !/^\d{1,3}$/.test(bits))) return undefined;
  const length = bits === undefined ? longest : Number(bits);
  return length >= WIDEST[version] && length <= longest ? `${plain}/${length}` : undefined;
}

/** As much TOML as a SAIL file needs: tables that begin with [[name]], and in them texts and lists of texts. */
function sail(text: string, service: string): string[] {
  const tables = text.replace(/^((?:[^"#\n]|"[^"\n]*")*)#.*$/gm, "$1").split(/^\s*\[\[/m);
  const values = (table: string | undefined, key: string) => [...(table?.match(new RegExp(`^\\s*${key}\\s*=\\s*(\\[[^\\]]*\\]|"[^"]*")`, "m"))?.[1] ?? "").matchAll(/"([^"]*)"/g)].map(match => match[1]);
  const table = (kind: string, name: string) => tables.find(table => table.startsWith(`${kind}]]`) && values(table, "name")[0]?.toLowerCase() === name.toLowerCase());
  const own = table("services", service);
  return [own, ...values(own, "prefix_sets").map(name => table("prefix_sets", name))].flatMap(table => [...values(table, "ipv4_prefixes"), ...values(table, "ipv6_prefixes")]);
}

/**
 * Every block of a list. Throws when it is empty, too long, or has something in it that is no block, so that the last good
 * one stays: half a list would call real bots false ones.
 */
export function readList(text: string, { form, service = "" }: Pick<Fetched, "form" | "service">): string[] {
  let all: unknown[];
  if (form === "lines") all = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  else if (form === "sail") all = sail(text, service);
  else {
    const { prefixes } = JSON.parse(text) as { prefixes?: Record<string, unknown>[] };
    if (!Array.isArray(prefixes)) throw new Error("There is no list of blocks in it.");
    all = prefixes.map(block => block?.ipv4Prefix ?? block?.ipv6Prefix ?? block?.ip_prefix ?? block?.ipv6_prefix);
  }
  if (!all.length) throw new Error("The list is empty.");
  if (all.length > MOST) throw new Error(`The list has ${all.length} blocks.`);
  return [...new Set(all.map(entry => { const block = blockOf(entry); if (!block) throw new Error(`"${String(entry).slice(0, 60)}" is no block of addresses.`); return block; }))];
}

/** An address as a row of 32 or 128 signs, each a 0 or a 1. */
const bitsOf = (plain: string) => (plain.includes(":") ? plain.split(":").map(group => Number.parseInt(group, 16).toString(2).padStart(16, "0")) : plain.split(".").map(part => Number(part).toString(2).padStart(8, "0"))).join("");
/** Blocks to look an address up in. That takes one look for each length of block that occurs, and not one for each block. */
export class Blocks {
  private readonly lengths = { 4: new Map<number, Set<string>>(), 6: new Map<number, Set<string>>() };
  constructor(blocks: Iterable<string>) {
    for (const block of blocks) {
      const [ip, bits] = block.split("/"), plain = plainAddress(ip);
      if (!plain) continue;
      const length = Number(bits ?? (isIP(plain) === 4 ? 32 : 128)), lengths = this.lengths[isIP(plain) as 4 | 6];
      if (!lengths.has(length)) lengths.set(length, new Set());
      lengths.get(length)!.add(bitsOf(plain).slice(0, length));
    }
  }
  /** `plain` is an address as `addressIn` gives it. */
  has(plain: string): boolean {
    const bits = bitsOf(plain);
    for (const [length, starts] of this.lengths[bits.length === 32 ? 4 : 6]) if (starts.has(bits.slice(0, length))) return true;
    return false;
  }
}
