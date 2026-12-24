import { isUuid, sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { decrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { isOpenDemo } from "../demo/open.ts";
import { listHooks } from "../hooks/hooks.ts";
import { KIND_NAMES } from "../hooks/kinds.ts";
import { mailReady } from "../mail.ts";
import { pushProblem } from "../push/send.ts";
import { STOPPABLE, stillWant, stopOf, type StopKind } from "./stops.ts";

/**
 * Where the messages of a site can go: Slack, the people of its workspace by mail and on their phones, and the web addresses
 * that somebody put in. A place is written as in `sent.place`. People stand there with their id, and whether they may still see
 * the site is asked again right before each message.
 */
export interface Way {
  place: string; kind: "slack" | "mail" | "hook" | "phone"; name: string; /** What stands behind a web address: a chat, or a program of one's own. */ sort?: string;
  /** Gets what has no places of its own: "Where all alerts of this site go". */ on: boolean;
  /** Why nothing arrives there now, although somebody may have chosen it. */ not?: string;
  /** This person wants no more mails of this kind. */ stopped?: true;
}
/** `alert_rules.to_whom`. Empty: where all alerts of the site go. `mails` are marks of addresses that belong to no member, on an install of one's own. */
export interface ToWhom { slack?: true; members?: string[]; mails?: string[]; hooks?: string[]; phones?: string[] }
const MARK = "~";

type Person = { id: string; email: string; phone: boolean };
/** Those who may open the site at this moment, the first ones first. */
const people = (site: Pick<Site, "id" | "workspace_id">) => sql<Person>(`select m.id, m.email, exists (select 1 from frondsight.push_devices d where d.member_id = m.id) as phone from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id
  where p.workspace_id = $1 and (p.only_sites is null or $2 = any (p.only_sites)) order by p.created_at, m.email`, [site.workspace_id, site.id]);
/** An address that is in the settings of the site and belongs to no member. It can stand in a rule without being written down there. */
const markOf = (address: string) => MARK + stopOf("", "alerts", address).hash;

export async function waysOf(site: Site, kind: StopKind = "alerts"): Promise<Way[]> {
  // A channel that is as made up as the demo itself. What goes there stays here.
  if (isOpenDemo(site.id)) return [{ place: "slack", kind: "slack", name: "Slack", on: true }];
  const [all, hooks] = await Promise.all([people(site), listHooks(site.id)]), chosen = new Set(site.alert_emails.map(address => address.toLowerCase())), known = new Set(all.map(person => person.email.toLowerCase()));
  // With many customers nobody but the people of the workspace can get mails, or a site could write to strangers in our name.
  const others = hosted() ? [] : site.alert_emails.filter(address => !known.has(address.toLowerCase())), still = new Set(await stillWant(site.id, kind, [...all.map(person => person.email), ...others]));
  const noMail = mailReady() ? undefined : hosted() ? "Mail cannot be sent right now." : "Email needs SMTP_URL and MAIL_FROM on the server.";
  const person = (place: string, address: string, on: boolean): Way => ({ place, kind: "mail", name: address, on, ...(!still.has(address) ? { stopped: true, not: `${address} stopped ${STOPPABLE[kind]}.` } : noMail ? { not: noMail } : {}) });
  return [
    ...(site.slack_webhook_enc ? [{ place: "slack", kind: "slack" as const, name: "Slack", on: true, ...(decrypt(site.slack_webhook_enc) ? {} : { not: "The saved Slack webhook cannot be read any more. Remove it, and add it again." }) }] : []),
    ...all.map(({ id, email }) => person(`mail:${id}`, email, chosen.has(email.toLowerCase()))), ...others.map(address => person(`mail:${markOf(address)}`, address, true)),
    ...hooks.map(hook => ({ place: `hook:${hook.id}`, kind: "hook" as const, name: hook.name, sort: KIND_NAMES[hook.kind], on: true, ...(!hook.lastAt ? { not: `"${hook.name}" has not taken a test yet. Send one under Settings, Notifications.` } : hook.enabled ? {} : { not: `"${hook.name}" is switched off under Settings, Notifications.` }) })),
    // The phone of somebody goes with the mails of that person: whoever wants no more of them does not want these messages.
    ...(kind === "alerts" && !pushProblem() ? all.filter(one => one.phone).map(({ id, email }) => ({ place: `phone:${id}`, kind: "phone" as const, name: `Devices of ${email}`, on: chosen.has(email.toLowerCase()) && still.has(email) })) : []),
  ];
}

const listOf = ({ slack, members = [], mails = [], hooks = [], phones = [] }: ToWhom): string[] => [...(slack ? ["slack"] : []), ...[...members, ...mails].map(id => `mail:${id}`), ...hooks.map(id => `hook:${id}`), ...phones.map(id => `phone:${id}`)];
/** Whether it was given places of its own. One that lost them all still has none of the others: it does not begin to tell everybody. */
export const hasOwn = (toWhom: ToWhom | null | undefined): boolean => Object.keys(toWhom ?? {}).length > 0;
/** The places that a rule names and that are still there, for the ticks of its form. */
export const ticked = (toWhom: ToWhom | null | undefined, ways: Way[]): string[] | null => (hasOwn(toWhom) ? listOf(toWhom!).filter(place => ways.some(way => way.place === place)) : null);
/** Out of the ticks. None at all, as null, means where all alerts of the site go. What is not one of the ways of this site is left out, whoever sent it. */
export function toWhomOf(places: unknown, ways: Way[]): ToWhom {
  if (places === null || places === undefined) return {};
  const chosen = Array.isArray(places) ? ways.filter(way => places.includes(way.place)).map(way => way.place) : [], after = (start: string) => chosen.filter(place => place.startsWith(start)).map(place => place.slice(start.length)), mails = after("mail:");
  if (!chosen.length) throw new Error("Choose at least one place.");
  const lists = { members: mails.filter(isUuid), mails: mails.filter(id => id.startsWith(MARK)), hooks: after("hook:"), phones: after("phone:") };
  return { ...(chosen.includes("slack") ? { slack: true } : {}), ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length)) };
}

/** The places that a message goes to now. `none` says why there are none, for the list of what was sent. */
export function placesFor(ways: Way[], toWhom?: ToWhom | null): { places: Way[]; none?: string } {
  const own = hasOwn(toWhom) ? listOf(toWhom!) : null, wanted = ways.filter(way => (own ? own.includes(way.place) : way.on)), places = wanted.filter(way => !way.not);
  if (places.length) return { places };
  return { places, none: wanted.length === 1 ? wanted[0].not : wanted.length ? wanted.every(way => way.stopped) ? "Everybody who was chosen has stopped these mails." : wanted.find(way => !way.stopped)!.not : own ? "The places that were chosen for this alert are gone. Choose others." : "No place is set up under Settings, Notifications." };
}

/** Whoever gets mails under this mark now, or nobody when the address was taken away. */
export const addressBehind = (site: Pick<Site, "alert_emails">, mark: string): string | undefined => (hosted() ? undefined : site.alert_emails.find(address => markOf(address) === mark));
