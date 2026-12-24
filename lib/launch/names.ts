import { randomBytes } from "node:crypto";
import type { CaaRecord } from "node:dns";
import { Resolver } from "node:dns/promises";
import { list, type Found } from "./found.ts";

/**
 * What the DNS says about the address of the service and about the domain that its mails come from. The servers of the domain
 * itself are asked. There a line counts the moment it is added, while every other server may go on for an hour with "there is
 * nothing", once somebody has asked too early. So no other one is ever asked for a name that may still be missing.
 */
/** Only tests say where: the server to begin with, and the port of all others. */
export interface Where { servers?: string[]; port?: number }

type Kind = "A" | "AAAA" | "CNAME" | "TXT" | "NS" | "MX" | "CAA";
interface Look<T = string> { lines: T[]; /** "none": nobody has this name. "empty": it is there, without such a line. "silent": nobody could tell. */ state: "there" | "empty" | "none" | "silent" }
interface Home { /** The part of the name that has servers of its own. */ zone?: string; look<T = string>(kind: Kind, name: string): Promise<Look<T>>; /** Asks the server that everybody asks. Only for names that belong to others. */ others<T = string>(kind: Kind, name: string): Promise<Look<T>> }

async function ask<T>(resolver: Resolver, kind: Kind, name: string): Promise<Look<T>> {
  try {
    const found = await resolver.resolve(name, kind) as unknown[], lines = kind === "TXT" ? (found as string[][]).map(parts => parts.join("")) : kind === "MX" ? (found as { exchange: string }[]).map(({ exchange }) => exchange) : found;
    return { lines: lines as T[], state: lines.length ? "there" : "empty" };
  } catch (error) { const { code } = error as { code?: string }; return { lines: [], state: code === "ENOTFOUND" ? "none" : code === "ENODATA" ? "empty" : "silent" }; }
}
/** What somebody buys: the last two parts of a name, or three below an ending such as co.uk, where nobody can add a line. */
const bought = (name: string) => name.split(".").slice(/(^|\.)(ac|co|com|edu|go|gob|gov|ne|net|or|org)\.[a-z]{2}$/.test(name) ? -3 : -2).join(".");
export async function homeOf(name: string, { servers, port }: Where = {}): Promise<Home> {
  const make = (list?: string[]) => { const made = new Resolver({ timeout: 2_000, tries: 2 }); if (list) made.setServers(list); return made; }, system = make(servers), labels = name.split(".");
  let zone: string | undefined, own = system;
  /** The servers that this part of the name has for itself. */
  const enter = async (part: string, names: string[]) => {
    const all = (await Promise.all(names.slice(0, 4).map(async one => (await ask<string>(system, "A", one)).lines))).flat(), next = make(all.slice(0, 2).map(ip => (port ? `${ip}:${port}` : ip)));
    zone = part;
    // Some networks let nobody ask but their own server. Then that one has to do.
    if (all.length && (await ask(next, "NS", part)).state !== "silent") own = next;
  };
  for (let at = labels.length - bought(name).split(".").length; at >= 0; at--) {
    const part = labels.slice(at).join(".");
    let found = zone ? await ask<string>(own, "NS", part) : await ask<string>(system, "NS", part);
    // Their servers only say that the next ones are elsewhere, which looks like nothing. But then the name is there, and may be asked for everywhere.
    if (zone && found.state === "empty") found = await ask<string>(system, "NS", part);
    if (found.state === "there") await enter(part, found.lines);
    else if (found.state === "silent" || (zone && found.state === "none")) break;
  }
  return { zone, others: (kind, name) => ask(system, kind, name), look: async (kind, name) => { const found = await ask<any>(own, kind, name); return found.state === "silent" && own !== system ? ask(system, kind, name) : found; } };
}

/** A line as it is typed in where a domain is managed. Two spaces in front keep it together on a narrow screen. */
function line(kind: string, name: string, value: string, zone = bought(name)): string[] {
  const short = name === zone ? "@" : name.slice(0, -zone.length - 1);
  return [`  Type   ${kind}`, `  Name   ${short}`, `  Value  ${value}`, short === "@" ? `Some companies want ${name} as the name, and not the @.` : `Some companies want the whole name, ${name}.`];
}
const caught = (name: string) => `The DNS did not answer for ${name}. Try again in a moment.`;

/** Whether the address of the service leads to this server, and whether a certificate can be had for it. `own` are the addresses of this server, the first one that of IPv4. */
export async function leadsHere(name: string, own: string[], where?: Where): Promise<Found> {
  const home = await homeOf(name, where), [ip] = own, zone = home.zone ?? bought(name), text: string[] = [];
  if (!home.zone) {
    const { state } = await home.others("NS", zone);
    if (state === "silent") return { fine: false, text: [caught(name)] };
    return { fine: false, text: [`There is no domain called ${zone} in the DNS. Is it written right? A new one takes some hours after it was bought. Then add this line where the domain is managed:`, ...line("A", name, ip)] };
  }
  /** All addresses, also those of another name that this one stands for. */
  const reach = async (kind: "A" | "AAAA"): Promise<Look> => {
    const straight = await home.look(kind, name);
    if (straight.state !== "empty") return straight;
    const { lines: [other] } = await home.look("CNAME", name);
    return other ? home.others(kind, other) : straight;
  };
  const four = await reach("A"), six = await reach("AAAA"), strange = four.lines.filter(one => !own.includes(one)), astray = six.lines.filter(one => !own.includes(one));
  if (four.state === "silent") return { fine: false, text: [caught(name)] };
  if (!four.lines.length) text.push(`${name} does not lead to this server yet. Add this line where ${zone} is managed:`, ...line("A", name, ip, zone));
  else if (!four.lines.includes(ip)) text.push(`${name} leads to ${list(strange)}, and not to this server. This is the line it needs where ${zone} is managed:`, ...line("A", name, ip, zone), "Is that the address of a proxy in front, as Cloudflare puts one there for a name with an orange cloud? Switch it off for this name. Its company would see every visitor of your customers, and everybody who signs in would seem to come from the same place.");
  else if (strange.length) text.push(`${name} leads to this server, but also to ${list(strange)}. Delete the A line for that where ${zone} is managed, or every second visitor ends up there.`);
  if (astray.length) text.push(`${name} has a line of the type AAAA that leads to ${list(astray)}, and not to this server. Delete it where ${zone} is managed. The service answers on IPv4.`);

  // Whoever looks after a domain can say who may make certificates for it. The line nearest to the name counts.
  for (let part = name; part.length >= zone.length; part = part.slice(part.indexOf(".") + 1)) {
    const { lines } = await home.look<CaaRecord>("CAA", part), makers = lines.flatMap(({ issue }) => (issue === undefined ? [] : [issue.split(";")[0].trim()]));
    if (!lines.length) continue;
    if (makers.length && !makers.includes("letsencrypt.org")) text.push(`A line of the type CAA at ${part} says who may make certificates${makers.some(Boolean) ? `, and names only ${list(makers.filter(Boolean))}` : ", and that is nobody"}. The certificate of the service comes from Let's Encrypt, so add this one:`, ...line("CAA", part, '0 issue "letsencrypt.org"', zone));
    break;
  }
  return text.length ? { fine: false, text } : { fine: true, text: [`${name} leads to this server (${ip}).`] };
}

/** One line out of several for SPF, of which only one may be there. Everybody who may send stays in it. */
export function mergeSpf(lines: string[]): string {
  const terms = [...new Set(lines.flatMap(one => one.trim().split(/\s+/).slice(1)))], end = terms.filter(term => /^[-~?+]?all$/i.test(term));
  return ["v=spf1", ...terms.filter(term => !end.includes(term)), end.includes("~all") || !end.length ? "~all" : end[0]].join(" ");
}
/**
 * Whether others can tell that a mail from this address is ours. What the sender's own page shows cannot be known here, so its
 * lines are only looked for. Once somebody has said that this page calls the domain verified, that counts for more.
 */
export async function mailLines(address: string, verified = false, where?: Where): Promise<Found> {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase(), home = await homeOf(domain, where), zone = home.zone ?? domain, text: string[] = [];
  if (!home.zone) return { fine: false, text: [`There is no domain called ${domain} in the DNS, so nobody takes mails from it.`] };
  const texts = async (name: string, start: RegExp) => { const { lines, state } = await home.look("TXT", name); return { state, lines: lines.filter(one => start.test(one.trim())) }; };
  const [spf, dmarc, above, keys, wild] = await Promise.all([texts(domain, /^v=spf1(\s|$)/i), texts(`_dmarc.${domain}`, /^v=DMARC1\b/i), texts(`_dmarc.${zone}`, /^v=DMARC1\b/i), home.look("TXT", `_domainkey.${domain}`), home.look("TXT", `x${randomBytes(6).toString("hex")}.${domain}`)]);
  if ([spf, dmarc, keys, wild].some(({ state }) => state === "silent")) return { fine: false, text: [caught(domain)] };
  let fine = true;
  const miss = (...lines: string[]) => { fine = false; text.push(...lines); };

  if (spf.lines.length === 1) text.push(`SPF is there: ${spf.lines[0]}`);
  else if (spf.lines.length) miss(`SPF is there ${spf.lines.length} times. Only one may be, or none of them counts. Delete them where ${zone} is managed, and add this one in their place:`, ...line("TXT", domain, mergeSpf(spf.lines), zone));
  // Many senders put it at a name of their own, where nobody can look for it who does not know that name.
  else if (!verified) text.push(`SPF is not at ${domain}. When the page of your sender shows such a line for this name, add it. It is of the type TXT and begins with v=spf1. Many senders want it at another name, such as send.${domain}, and then nothing is missing.`);

  // The key stands below _domainkey, under a name that only the sender knows. When there is one, the DNS says of _domainkey itself
  // that it is there and empty. When it says so of any name, nothing follows from it.
  if (verified) text.push("SPF and DKIM are verified, as the page of your sender told you.");
  else if (keys.state === "none") miss("DKIM is missing. The page of your sender shows one line or several for it, each with a name that ends with _domainkey.");
  else text.push(wild.state === "none" ? "DKIM is there. Whether it is the right key, the page of your sender says." : "DKIM cannot be seen from here, because this domain has an answer for every name. The page of your sender says whether it is there.");

  const rules = dmarc.lines.length ? dmarc.lines : above.lines;
  if (rules.length === 1) text.push(`DMARC is there: ${rules[0]}`);
  else miss(rules.length ? `DMARC is there ${rules.length} times. Only one may be, or none of them counts. Delete all but one.` : `DMARC is missing. This line is a good beginning, and asks nobody to turn anything away yet:`, ...(rules.length ? [] : line("TXT", `_dmarc.${domain}`, "v=DMARC1; p=none", zone)));
  return { fine, text };
}
/** Whether a letter to this address can arrive anywhere. */
export async function takesMail(address: string, where?: Where): Promise<Found> {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase(), home = await homeOf(domain, where), { lines, state } = await home.look("MX", domain);
  if (state === "silent") return { fine: false, text: [caught(domain)] };
  // "." is the way to say that a domain takes no mail.
  if (lines.some(one => one && one !== ".")) return { fine: true, text: [`Mail to ${address} goes to ${lines[0]}.`] };
  return { fine: false, text: [`No mail can reach ${address}. ${domain} has no line of the type MX, which says where its mail goes. The company where the mailbox lies shows the lines.`] };
}
