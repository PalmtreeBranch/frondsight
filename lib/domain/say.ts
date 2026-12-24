import { hosted } from "../core/env.ts";
import { clock, date, dateTime } from "../format.ts";
import { AUTHORITY, proofName, proofOf, type Seen } from "./look.ts";
import type { NameRow } from "./names.ts";

/** What is said about a name, on the page, in messages and to assistants: what is, and what to do next. */

type Known = Pick<NameRow, "name" | "state" | "error" | "found">;
const DAY = 86_400_000;
/** When there should have been a new certificate long before. Caddy begins when a third of the time is left, and from 2028 that is no more than 15 days. */
export const SOON = 10 * DAY;
const among = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);

/** The name as it is written in the form of a provider, which adds the domain by itself. As long as nobody knows where the domain begins, it is the whole name. */
export const shortName = (name: string, { zone }: Seen) => (zone && name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : name);

/** What the last look had against it, and the way out. */
function obstacle({ name, state, error, found }: Known, target: string): { fact: string; way: string } {
  const yet = state === "waiting";
  switch (error) {
    case "missing": return found.nobodys ? { fact: `There is no domain called ${found.nobodys}${yet ? "" : " any more"}.`, way: yet ? "Look whether it is written right. A new one takes a few hours after it was registered." : "Ask the company where you registered it." } : yet ? { fact: `There is no record for ${name} yet.`, way: "A new one can take a few minutes until everybody sees it." } : { fact: `There is no record for ${name} any more.`, way: "Put the record back." };
    case "elsewhere": return found.star ? { fact: `${name} leads to ${found.to ?? "another address"}, like every name of your domain that has no record of its own.`, way: yet ? "Create a record for it, or change the one that is there." : "Put its record back." } : { fact: `${name} leads to ${found.to ?? "another address"}, and it has to lead to ${target}.`, way: yet ? "If something of yours runs there, remove this name here and take another one. If not, change the record." : "Change the record back." };
    case "doubled": return found.to ? { fact: `The record leads to ${found.to}, because your provider adds your own domain to the end.`, way: `Put a full stop behind ${target}.` }
      : { fact: `The record is there, but for ${name}.${found.zone}, because your provider adds your domain by itself.`, way: `Write only ${shortName(name, found)} into the field for the name.` };
    case "proxied": return { fact: `${name} goes through Cloudflare's proxy, so nobody sees where it leads, and we get no certificate for it.`, way: found.star ? 'Create a record for it with the proxy status "DNS only", or change the one that is there.' : 'Set the proxy status of the record to "DNS only".' };
    case "ipv6": return { fact: `${name} has an AAAA record as well, which leads to ${found.to}. Browsers go there first.`, way: "Delete that record." };
    case "caa": return { fact: found.only?.includes(AUTHORITY) ? `The CAA records of your domain allow certificates from ${AUTHORITY} for another account or another kind of check only.` : found.only?.length ? `The CAA records of your domain allow certificates from ${among(found.only)} only. Ours come from ${AUTHORITY}.` : "The CAA records of your domain allow no certificates at all.", way: `Add one more CAA record beside them: 0 issue "${AUTHORITY}".` };
    case "uneven": return { fact: "Some of your name servers know the record, and some do not.", way: "Right after a change that passes by itself." };
    case "silent": return { fact: `The name servers of ${found.zone ?? name} did not answer.`, way: "We ask again by ourselves." };
    case "proof": return { fact: `${name} leads to FrondSight.`, way: "One more record shows that this name is yours." };
    case "moved": return { fact: `Somebody showed with a record in your domain that ${name} is theirs, so it belongs to another site now.`, way: "If that was nobody you know, look who can change the records of your domain." };
    case "away": case null: return { fact: "", way: "" };
  }
}
const LOST = "The script cannot load there, so visits are missing.", MEANWHILE = "Until then, use the tag that Settings, Tracking shows.";
/** On an install of one's own, whoever reads this can look why no certificate comes. A customer of a service can only wait. */
const why = () => (hosted() ? [] : ["Look whether the Caddy that comes with FrondSight runs, and what its log says."]);

/** `waiting` for a record, for the `certificate`, or `ready`. `broken` when it stopped leading here. */
export type Stage = "waiting" | "certificate" | "ready" | "broken" | "removed";
export interface NameRecord { type: "CNAME" | "TXT"; /** What to write, and the whole name for those who are asked for it. */ name: string; whole: string; value: string }
export interface NameView {
  name: string; stage: Stage; says: string; /** What is not in the way yet, and will be. */ warning: string; records: NameRecord[]; /** There is a record already, so nobody has to create one. */ wrong: boolean; /** Who runs the name servers. */ at: string | null;
  /** When the certificate ends. */ until: Date | null; /** The last visit through it. */ seen: Date | null; /** Nobody looks any more, unless somebody asks for it. */ asleep: boolean; /** Its certificate should have come by now, and did not. */ stuck: boolean;
}

/** Everything about a name in words. `target` is where its record has to lead. */
export function viewOf(row: NameRow, target: string, timezone: string, now = new Date()): NameView {
  const { name, state, found } = row, away = row.error === "away", error = row.error === "away" ? null : row.error, { fact, way } = obstacle(row, target), against = `${fact} ${way}`, until = row.certificate_until && row.certificate_until > now ? row.certificate_until : null, day = (at: Date) => date(at, timezone);
  // Whoever copies the target once more needs the full stop with it, or their provider adds the domain again.
  const cname: NameRecord = { type: "CNAME", name: shortName(name, found), whole: name, value: error === "doubled" && found.to ? `${target}.` : target }, whose: NameRecord = { type: "TXT", name: shortName(proofName(name), found), whole: proofName(name), value: proofOf(row.site_id, name) };
  const view = (stage: Stage, says: string, warning = ""): NameView => ({ name, stage, says, warning, records: stage === "removed" || (stage === "broken" && state === "good") || ((error === "caa" || error === "ipv6") && !until) ? [] : error === "proof" ? [whose] : [cname], wrong: ["elsewhere", "doubled", "proxied", "uneven"].includes(error ?? ""), at: found.at ?? null, until, seen: row.seen_at, asleep: !row.gone_at && (!row.again || row.suspended), stuck: stage === "certificate" && (away || row.waits === "rest" || row.suspended) });
  if (row.gone_at) return view("removed", error === "moved" ? against : `Removed. Its place is free again on ${day(new Date(row.gone_at.getTime() + 7 * DAY))}.`);
  if (state === "waiting") return view("waiting", `${error ? against : `We look whether ${name} leads to FrondSight.`}${row.again ? "" : " We looked for a week and stopped. Press Check, and we look for another one."}`);
  if (state === "lost") return view("broken", `${fact} ${LOST} ${way} ${MEANWHILE}`);
  if (until) {
    const warning = error === "caa" ? `${against} Without it the certificate ends on ${day(until)}, and then the script cannot load any more.` : error ? against : until.getTime() - now.getTime() < SOON ? `The certificate ends on ${day(until)}, and a new one has not come yet. We ask for it every day.` : "";
    // Before anybody has to hear of a bad look, there is a second one.
    const says = error && error !== "caa" ? `${name} worked until now, and our last look went wrong. That can be chance, so we look again soon.`
      : !row.seen_at ? warning ? `${name} works. Leave the old tag on your site until this is solved.` : `${name} is ready. Replace the tag on your site, and visits arrive through it.`
      : now.getTime() - row.seen_at.getTime() < 2 * DAY ? `Visits arrive through ${name}.` : `${name} is ready. The last visit through it came on ${day(row.seen_at)}.`;
    return view("ready", says, warning);
  }
  // Whoever is suspended is not looked after, so nothing may be promised.
  if (row.suspended) return view("certificate", `${name} gets no certificate as long as your workspace is suspended.`);
  const again = row.again ? `We try again ${row.again.getTime() - now.getTime() < DAY / 2 ? `at ${clock(row.again, timezone)}` : `on ${dateTime(row.again, timezone)}`}` : "We try again by ourselves", slow = !!row.asked_at && now.getTime() - row.asked_at.getTime() > 90_000, unsure = error === "silent" || error === "uneven";
  const own = !hosted(), help = (away || row.waits === "rest" || slow && !row.waits ? why() : []).map(line => ` ${line}`).join("");
  // Visits came through it until its certificate got lost, so by now some are missing.
  if (row.seen_at && (!error || unsure)) {
    const next = away ? own ? "Nothing here gets a new one" : "We cannot get a new one yet, and go on trying" : row.waits === "room" ? "There were many new certificates just now, so a new one waits for its turn, in three hours at the latest" : row.waits === "rest" ? again : `A new one is on its way${slow ? " and takes longer than usual" : ""}`;
    return view("broken", `${name} has no certificate right now. ${LOST} ${next}.${help} ${MEANWHILE}`);
  }
  // Nothing can be asked for as long as the record is not right.
  if (error) return view(unsure ? "certificate" : "waiting", against);
  if (away) return view("certificate", own ? `${name} leads to this server, but nothing here gets a certificate for it.${help}` : `${name} leads to FrondSight. We cannot get its certificate yet, and go on trying. There is nothing for you to do.`);
  if (row.waits === "room") return view("certificate", `${name} leads to FrondSight. There were many new certificates just now, so this one waits for its turn. It comes by itself, in three hours at the latest.`);
  if (row.waits === "rest") return view("certificate", `${name} leads to FrondSight, but the certificate did not come. ${again}, and your old tag goes on counting until then.${help}`);
  return view("certificate", `${name} leads to FrondSight. The certificate is on its way, ${!slow ? "which takes a minute at most." : own ? `and takes longer than usual.${help}` : "and takes longer than usual. There is nothing for you to do."}`);
}

/** The words for a name that stopped leading here, for whoever gets the messages of the site. */
export const lossOf = (row: Known, target: string) => { const { fact, way } = obstacle(row, target); return { subject: `${row.name} does not lead to FrondSight any more`, lines: [fact, LOST, way, MEANWHILE] }; };
/** It worked, and its certificate got lost. */
export const bareOf = (row: Known, again: Date, timezone: string) => ({ subject: `${row.name} has no certificate right now`, lines: [LOST, `It leads to FrondSight as it should, but a new certificate did not come. We try again on ${dateTime(again, timezone)} and go on until it is there.`, ...why(), MEANWHILE] });
export const movedOf = (row: Known, target: string) => { const { fact, way } = obstacle({ ...row, error: "moved" }, target); return { subject: `${row.name} is set up for another site now`, lines: [fact, way] }; };
export const endingOf = (row: Known, until: Date, target: string, timezone: string) => { const { fact, way } = obstacle(row, target); return { subject: `The certificate of ${row.name} ends soon`, lines: [`It ends on ${date(until, timezone)}, and a new one has not come. After that, browsers load nothing from ${row.name}, and visits are missing.`, ...(row.error === "caa" ? [fact, way] : [...why(), `If it does not come in time, use the tag that Settings, Tracking shows by then.`])] }; };
/** What stays behind at the domain of somebody who deletes the sites of these names. */
export const leftOf = (names: string[]) => { const many = names.length > 1; return names.length ? `You do not need the DNS ${many ? "records" : "record"} of ${names.length > 3 ? `your ${names.length} names` : among(names)} after that. Delete ${many ? "them" : "it"} too, and take the tag out of your pages.` : undefined; };
