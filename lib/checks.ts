import { isIP } from "node:net";
import { failingChores } from "./chores/soon.ts";
import { databaseIsOpen, one } from "./core/db.ts";
import { numberEnv, publicUrl } from "./core/env.ts";
import { ago, bytes } from "./format.ts";
import { lastRound } from "./core/scheduler.ts";
import { announced, clientIp, isPrivate } from "./ingest/client.ts";
import { sharedAddress } from "./ingest/shared.ts";
import { mailReady } from "./mail.ts";
import { VERSION } from "./version.ts";

/** One thing about this server: how it stands, and what to do about it. */
export interface Check { name: string; state: "good" | "look" | "off"; text: string }

const isLocal = (host: string) => /^(localhost|127\.|\[::1\])/.test(host) || /\.(local|localhost)(:\d+)?$/.test(host);
/** Whether a service on the internet can come here at all: https on the usual port, under a name or address that is not a private one. */
export function isPublic(origin: string): boolean {
  const { protocol, host, hostname, port } = new URL(origin), name = hostname.replace(/^\[|\]$/g, "");
  return protocol === "https:" && !port && !isLocal(host) && (isIP(name) ? !isPrivate(name) : name.includes("."));
}

/** Visitors are told apart by their address, so a proxy that hides it makes one visitor of everybody. */
function whoIsWho(headers: Headers, ip: string): Omit<Check, "name"> {
  const said = announced(headers), shared = sharedAddress(), inside = !isIP(ip) || isPrivate(ip), hops = numberEnv("TRUSTED_PROXY_HOPS", 1, 0, 10);
  if (said && said.hops < hops && !process.env.CLIENT_IP_HEADER) return { state: "look", text: `TRUSTED_PROXY_HOPS is ${hops}, and only ${said.hops} ${said.hops === 1 ? "proxy stands" : "proxies stand"} in front. A visitor can then write any address. Set it to ${said.hops}.` };
  if (said && said.ip !== ip) return { state: "look", text: `You seem to arrive from ${ip}, and the proxies in front say ${said.ip}. If that is your address, set TRUSTED_PROXY_HOPS=${said.hops}. Until then everybody counts as the same visitor.` };
  if (inside) return { state: "look", text: `You arrive from ${ip}, an address inside a private network. That is right if it is the one of your computer. If not, everybody counts as the same visitor, and the proxy in front has to pass on X-Forwarded-For.` };
  if (shared) return { state: "look", text: `Several visitors came from ${shared} today and count as one, because that address is inside your own network. Docker does this to everyone who comes over IPv6. Publish the ports of your proxy as 0.0.0.0:80:80 and 0.0.0.0:443:443.` };
  return { state: "good", text: `You arrive from ${ip}. If that is not your own address, a service in front hides it, and CLIENT_IP_HEADER has to name the header where it writes it down.` };
}

/** The mistakes that people make when they put this online, each looked up instead of asked. */
export async function serverChecks(headers: Headers, now = new Date()): Promise<Check[]> {
  const url = publicUrl(), host = headers.get("x-forwarded-host") ?? headers.get("host") ?? "", secure = headers.get("x-forwarded-proto")?.split(",")[0].trim() === "https", ip = clientIp(headers);
  const known = url ? new URL(url) : undefined, checks: Check[] = [];
  const local = isLocal(host);

  checks.push(!known ? { name: "Address", state: local ? "off" : "look", text: "PUBLIC_URL is not set. Without it, messages have no links to the app." }
    : known.host !== host ? { name: "Address", state: "look", text: `PUBLIC_URL says ${known.host}, and you are here through ${host}. The code for your site and the links in messages use ${known.host}.` }
      : { name: "Address", state: "good", text: url });
  checks.push(known?.protocol === "https:" || secure ? { name: "Https", state: "good", text: "Sign-ins and visits travel encrypted." }
    : local ? { name: "Https", state: "off", text: "Not needed while only this computer can reach it." }
      : { name: "Https", state: "look", text: "This address is not encrypted, and sites on https cannot send visits to it. Put a proxy with a certificate in front. The bundled one starts with the https profile." });
  if (!local) checks.push({ name: "Visitor addresses", ...whoIsWho(headers, ip) });

  const round = lastRound();
  checks.push(process.env.SCHEDULER === "off" ? { name: "Background work", state: process.env.CRON_SECRET ? (round ? "good" : "look") : "look", text: !process.env.CRON_SECRET ? "The timer is off and CRON_SECRET is not set, so nothing syncs and no alert is sent." : round ? `The timer is off. /api/cron last ran ${ago(round, now.getTime()).toLowerCase()}.` : "The timer is off, and /api/cron has not been called since the start." }
    : { name: "Background work", state: "good", text: round ? `Databases and alerts were last looked at ${ago(round, now.getTime()).toLowerCase()}.` : "Starts a few seconds after the server." });
  for (const { id, error } of await failingChores()) checks.push({ name: "Background work", state: "look", text: `"${id}" goes wrong again and again, and is tried again by itself. It says: ${error}` });
  checks.push(mailReady() ? { name: "Email", state: "good", text: "Set up through SMTP_URL. Send yourself the weekly summary under Notifications to try it." } : { name: "Email", state: "off", text: "Set SMTP_URL and MAIL_FROM to send alerts by email. Slack works without it." });

  const room = await one<{ version: string; mine: number }>("select current_setting('server_version') as version, (select coalesce(sum(pg_total_relation_size(c.oid)), 0) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'frondsight' and c.relkind = 'r') as mine");
  const size = `Postgres ${room!.version.split(" ")[0]}. FrondSight takes up ${bytes(room!.mine)}.`;
  checks.push(databaseIsOpen() ? { name: "Database", state: "look", text: `${size} The connection to it is not encrypted, and the database does not offer it. Turn on SSL there, or put both on a private network.` } : { name: "Database", state: "good", text: size });
  checks.push({ name: "Version", state: "good", text: `FrondSight ${VERSION}, Node ${process.versions.node}.` });
  return checks;
}
