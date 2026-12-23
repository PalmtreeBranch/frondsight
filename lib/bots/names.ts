import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { Gate, isBusy } from "../core/gate.ts";
import { isPublicAddress, plainAddress } from "../core/public-address.ts";

/**
 * Whether an address belongs to the maker of a bot, by its name. The owner of an address can give it any name, so the name has to
 * lead back to the address as well: that answer comes from the maker. Only names that end the way the maker says are asked for.
 *
 * What was found out is remembered for a day, in memory and nowhere else.
 */
const DAY = 24 * 3_600_000, SOON = 10 * 60_000, REMEMBERED = 20_000, NAMES = 5;
interface Names { gate: Gate; known: Map<string, { until: number; answer: Promise<boolean> }> }
// Pages and routes each have a copy of this file, and one line counts for both. Ten questions at once for the whole install, and a thousand that wait.
const holder = globalThis as unknown as { __frondsightBotNames?: Names; /** Tests put their own name server here, such as 127.0.0.1:5353. */ __frondsightNameServers?: string[] };
const names = () => (holder.__frondsightBotNames ??= { gate: new Gate({ each: 10, all: 10, line: 1_000, lineAll: 1_000, patience: 60_000 }), known: new Map() });

/** The name server says that there is none, in contrast to one that did not answer. */
const none = (error: unknown) => /^(ENOTFOUND|ENODATA|EBADNAME)$/.test(String((error as { code?: unknown })?.code));
/** Where the names of an address stand, such as 1.66.249.66.in-addr.arpa. `reverse()` of Node says "not found" also when nobody answered. */
const placeOf = (ip: string) => (isIP(ip) === 4 ? `${ip.split(".").reverse().join(".")}.in-addr.arpa` : `${ip.split(":").map(group => group.padStart(4, "0")).join("").split("").reverse().join(".")}.ip6.arpa`);
async function look(ip: string, endings: readonly string[]): Promise<boolean> {
  // Node looks once a second whether the time is up, so this ends after two.
  const resolver = new Resolver({ timeout: 1_900, tries: 1 }), ask = (question: Promise<string[]>) => question.catch(error => { if (none(error)) return []; throw error; });
  if (holder.__frondsightNameServers) resolver.setServers(holder.__frondsightNameServers);
  const hosts = (await ask(resolver.resolvePtr(placeOf(ip)))).map(host => host.toLowerCase().replace(/\.$/, "")).filter(host => endings.some(ending => host.endsWith(ending)));
  for (const host of hosts.slice(0, NAMES)) if ((await ask(isIP(ip) === 4 ? resolver.resolve4(host) : resolver.resolve6(host))).some(found => plainAddress(found) === ip)) return true;
  return false;
}

/**
 * `ip` as `addressIn` gives it, `endings` such as ".googlebot.com". Undefined when nobody could tell in time, or when more wait
 * already than will ever get their turn.
 */
export async function hasName(ip: string, endings: readonly string[]): Promise<boolean | undefined> {
  if (!isPublicAddress(ip)) return false;
  const { gate, known } = names(), key = `${ip} ${endings.join(" ")}`, now = Date.now(), before = known.get(key);
  if (before && before.until > now) return before.answer.catch(() => undefined);
  const entry = { until: now + DAY, answer: gate.run("", () => look(ip, endings)) };
  known.delete(key); known.set(key, entry);
  if (known.size > REMEMBERED) known.delete(known.keys().next().value!);
  // No answer is not remembered for long, and one that never got its turn not at all.
  return entry.answer.catch(error => { entry.until = isBusy(error) ? 0 : Date.now() + SOON; return undefined; });
}
