import { Resolver } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { outgoingIp } from "../operator.ts";

const ranges = (family: "ipv4" | "ipv6", list: string) => { const found = new BlockList(); for (const range of list.split(" ")) { const [start, bits] = range.split("/"); found.addSubnet(start, Number(bits), family); } return found; };
/**
 * Everything in the registries of special addresses that IANA keeps, also the few that are reachable from everywhere, and
 * what is no single machine, such as multicast. The last one looks public, and is where Azure answers its own machines.
 */
const SPECIAL4 = ranges("ipv4", "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.31.196.0/24 192.52.193.0/24 192.88.99.0/24 192.168.0.0/16 192.175.48.0/24 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/3 168.63.129.16/32");
/** All that was ever given out to be reached from everywhere. What lies beyond it is local, or carries another address inside. */
const GLOBAL6 = ranges("ipv6", "2000::/3");
const SPECIAL6 = ranges("ipv6", "2001::/23 2001:db8::/32 2002::/16 2620:4f:8000::/48 3fff::/20");

/**
 * An IP address in the one way to write it, so that two can be compared. One that only carries an IPv4 address, on a machine
 * or in a network that has no IPv4 of its own, is that address. Undefined for anything else.
 */
export function plainAddress(ip: string): string | undefined {
  // "%" names a network card of this machine.
  if (!isIP(ip) || ip.includes("%")) return undefined;
  if (isIP(ip) === 4) return ip;
  const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split("::").map(part => (part ? part.split(":").map(group => parseInt(group, 16)) : []));
  const groups = tail ? [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail] : head, start = groups.slice(0, 6).join(":");
  if (start === "0:0:0:0:0:65535" || start === "100:65435:0:0:0:0") return groups.slice(6).flatMap(group => [group >> 8, group & 255]).join(".");
  return groups.map(group => group.toString(16)).join(":");
}

/** Whether an address belongs to a machine on the internet, and not to this one, its network or nobody. */
export function isPublicAddress(ip: string): boolean {
  const plain = plainAddress(ip);
  if (!plain) return false;
  return isIP(plain) === 4 ? !SPECIAL4.check(plain) : GLOBAL6.check(plain, "ipv6") && !SPECIAL6.check(plain, "ipv6");
}

/** Every IP address of a host. "unknown" when no host has this name, "silent" when nobody could tell. */
export async function lookUp(host: string): Promise<string[] | "unknown" | "silent"> {
  // Not the resolver of the system: that one works on four threads, and four slow names would hold up every sign-in.
  const resolver = new Resolver({ timeout: 2_000, tries: 2 }), timer = setTimeout(() => resolver.cancel(), 5_000);
  const answers = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  clearTimeout(timer);
  const found = answers.flatMap(answer => (answer.status === "fulfilled" ? answer.value : []));
  return found.length ? found : answers.every(answer => answer.status === "rejected" && /^(ENOTFOUND|ENODATA|EBADNAME)$/.test(answer.reason?.code)) ? "unknown" : "silent";
}
/**
 * At most four IP addresses of a host, IPv4 first, once every one of them is known to be on the internet, and not this server.
 * "private" when one is not. Whoever connects uses these and never the name, which can lead elsewhere a moment later.
 */
export async function addressesOf(host: string, find: (host: string) => Promise<string[] | "unknown" | "silent"> = lookUp): Promise<string[] | "unknown" | "silent" | "private"> {
  const found = isIP(host) ? [host] : await find(host);
  if (typeof found === "string") return found;
  const own = new Set([...Object.values(networkInterfaces()).flatMap(cards => (cards ?? []).map(card => card.address)), outgoingIp() ?? ""].map(plainAddress));
  if (!found.length || !found.every(ip => isPublicAddress(ip) && !own.has(plainAddress(ip)))) return "private";
  return [...new Set(found)].sort((a, b) => isIP(a) - isIP(b)).slice(0, 4);
}
