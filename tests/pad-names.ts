import dns from "node:dns";
import promises from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

/** Loaded before a program that a test starts: every question to the DNS goes to the name server of the test, and every address in example.com is this computer. */
const at = [`127.0.0.1:${process.env.PAD_NAMES}`], { lookup } = dns;
/** One that always asks there, whatever else it is told. */
const leading = <T extends new (options?: dns.ResolverOptions) => { setServers(list: string[]): void }>(kind: T) => new Proxy(kind, { construct(target, given) { const made = new target(...(given as [])); made.setServers(at); made.setServers = () => {}; return made; } });
promises.Resolver = leading(promises.Resolver); dns.Resolver = leading(dns.Resolver);
dns.lookup = ((host: string, ...rest: Parameters<typeof lookup> extends [unknown, ...infer R] ? R : never) => lookup(/(^|\.)example\.com$/.test(host) ? "127.0.0.1" : host, ...rest)) as typeof lookup;
syncBuiltinESMExports();
