import { boughtEvents, filled, thePlan } from "../billing/month.ts";
import { AGREEMENT_YEARS, ALONE_DAYS, KEEP_DAYS, PAST_DUE_DAYS, plans, WARN_DAYS, type Plan } from "../billing/plans.ts";
import { costs } from "../billing/prices.ts";
import { botMonth } from "../bots/count.ts";
import { isUuid, one, sql } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { withLease } from "../core/lease.ts";
import { clock, count, several } from "../format.ts";
import { sendMail, type Mail } from "../mail.ts";
import { printable, tellOperator } from "../operator-notes.ts";
import { billingReady, operator, supportEmail } from "../operator.ts";
import { dayOf, daysOf, fillsOf, type Fills } from "../usage/breakdown.ts";
import { launchWaits } from "../usage/launch.ts";
import { EVENT_BYTES, usageOf, type Usage } from "../usage/meter.ts";
import { monthly, mostly, weight } from "../usage/pace.ts";
import { ceilingIn, launchRoom, standingOf, WORKSPACE, type Standing, type WorkspaceRow } from "./standing.ts";
import { seenIn, seenText } from "./trial.ts";
import { adminsOf } from "./workspaces.ts";

/**
 * Every message to the admins of a workspace: the words, and how it leaves. Each says what happened, what happens next and
 * when, and what to do. When one is due stands in care.ts.
 */

interface About {
  row: WorkspaceRow; now: Date; facts: Record<string, string>;
  /** As if it were not suspended. What a suspension means is said besides. */ stands: Standing;
  usage?: Usage; /** How many events a month may have by itself in a launch, when there can be one this month. */ launch?: number;
  /** How often bots came this month. */ bots?: number;
  /** What came in this month, by site and by event. */ fills?: Fills;
  /** What a trial has seen, and which size would do. `site` is the first one, or null without one. */ trial?: { said: string; site?: string | null };
}
interface Line { text: string; url?: string }
interface Words { subject: string; intro: string; lines: (string | Line | false | null | undefined)[]; /** The tab where something can be done about it, and what. */ go?: [tab: "plan" | "people" | "data", label: string] }

const later = (at: Date, days: number) => new Date(at.getTime() + days * 86_400_000);
/** Days are those of UTC, as everywhere in what we promise. */
const day = (at: Date) => at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
/** With the time, because in America it is still the day before. Nobody should find their data gone too early. */
const moment = (at: Date) => `${day(at)} at ${clock(at, "UTC")} UTC`;
const nextMonth = (now: Date) => day(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)));
const named = (name: string) => `"${printable(name)}"`;
/** Of a list that customers made as long as they liked. */
const MOST = 30;
/** A sentence with the address to write to. Without one it is left out. */
const write = (text: (email: string) => string) => { const email = supportEmail(); return email && text(email); };

const over = ({ plan }: Standing) => (plan ? "plan" : "trial");
const holder = ({ state }: Standing) => (state === "trial" ? "the trial" : "the plan");
/** What happens once nobody has a plan any more. */
const without = ({ stopsAt, deletesAt }: Standing, now: Date) => [
  stopsAt && stopsAt > now && `Visits and events are still taken in until ${day(stopsAt)}, so nothing is missing if you choose a plan before then.`,
  deletesAt && `The data is kept until ${day(deletesAt)}. Then it is deleted.`,
  "Until then you can download it on the Data tab.",
];
const outside = () => write(email => `If these events are not yours, write to ${email}. The id of a site can be read by everybody, so somebody else may be sending them.`);
const ask = () => write(email => `For a larger plan than that, please write to ${email}.`);
/** What comes with the next plan. */
const price = (plan: Plan) => `It costs ${costs(plan)}.`;
/** Where collecting stops need not be the end. */
const beyond = (launch: number | undefined) => (launch ? ` Once a year visits are counted beyond that by themselves, up to ${count(launch)} events, so that a good launch is not cut off.` : "");
const megabytes = (size: number) => `${count(size / 1_000_000)} MB`;
/** The smallest plan that holds so many events and more than there is room for now, or else the largest. Nothing for whoever has the largest. */
const larger = ({ state, limit }: Standing, events: number) => { const more = plans.filter(plan => state === "trial" || plan.events > limit!); return more.find(plan => plan.events >= events) ?? more.at(-1); };
/** The next plan when it opens again what has come to its end. That one can be too small as well. */
const wayOut = ({ row, stands, usage, now }: About, browser: boolean) => {
  const { all, servers } = filled(usage!), plan = larger(stands, all);
  return plan && ceilingIn(standingOf({ ...row, suspended_at: null, gift_plan: plan.id, gift_until: null }, row, true, now), row, usage!.month, browser)! > (browser ? all : servers) ? plan : undefined;
};
const backups = (at: Date) => { const days = operator()?.backupDays; return days ? `Copies in our backups are gone ${days} days after that at the latest, on ${day(later(at, days))}.` : undefined; };

/** For whoever has made a workspace and gone no further. The first two show something at once, so they come before the script. */
const doors = (workspaceId: string, site: string | null): Line[] => (site === null ? [{ text: "Add your site. That takes a minute.", url: `${publicUrl()}/new?workspace=${workspaceId}` }] : [
  { text: "Connect your payments. That takes 5 minutes, and you see everything since your first sale.", url: `${publicUrl()}/${site}/settings?tab=payments` },
  { text: "Bring your history from another tool or from a file. That takes 5 minutes, and the rest happens in the background.", url: `${publicUrl()}/${site}/import` },
  { text: "Put the script on your site. That takes 10 minutes, and you see visits from then on.", url: `${publicUrl()}/${site}/settings?tab=install` },
]);

const WORDS: Record<string, (about: About) => Words> = {
  "trial-ending": ({ row, stands: { until }, now, trial }) => {
    const choose = `Choose a plan before ${day(until!)}, and everything goes on as it is. Without one nobody can read the reports from then on.`, then = without(standingOf({ ...row, suspended_at: null, ended_at: null }, row, true, until!), now);
    return {
      subject: `The trial of ${named(row.name)} ends on ${day(until!)}`, intro: trial?.said || choose,
      lines: trial?.site === undefined ? [trial?.said && choose, ...then] : [...doors(row.id, trial.site), `To go on after ${day(until!)}, choose a plan. Without one nobody can read the reports from then on.`, ...then], go: ["plan", "Choose a plan"],
    };
  },
  "gift-ending": ({ row, stands: { limit, until }, now }) => {
    const then = standingOf({ ...row, suspended_at: null, ended_at: null }, row, true, until!), first = `${named(row.name)} has ${thePlan(limit)} a month for free until ${day(until!)}.`, choose = " Choose a plan before then, and everything goes on as it is.";
    return {
      subject: `The free plan of ${named(row.name)} ends on ${day(until!)}`, go: ["plan", then.endedAt ? "Choose a plan" : "See your plan"],
      intro: first + (then.endedAt ? `${choose} Without one nobody can read the reports from then on.` : then.state === "trial" ? ` From then on your trial goes on, until ${day(then.until!)}.` : ` From then on the plan counts that you pay for, with ${count(then.limit!)} events a month.`),
      lines: then.endedAt ? without(then, now) : [then.state === "past_due" && `A payment for it is open. Please pay it by ${moment(then.until!)}.`, then.state === "trial" ? "To go on after that, choose a plan." : "If that is not enough, choose a larger plan before then."],
    };
  },
  "payment-failed": ({ row }) => {
    // A free plan can go on beside it, so this looks at what was bought.
    const by = later(row.past_due_since!, PAST_DUE_DAYS), then = standingOf({ ...row, suspended_at: null, ended_at: null }, { ...row, status: "canceled" }, true, later(by, 1 / 86_400));
    return {
      subject: `A payment for ${named(row.name)} did not go through`, intro: `The payment for ${thePlan(boughtEvents(row))} is open. Please pay it by ${moment(by)}. Until then everything goes on as before.`,
      lines: ["The Plan tab takes you to your invoices. There you can pay the open one, with the same card or another one.", `If it stays open, the plan ends${then.endedAt ? " and nobody can read the reports any more" : ""}. Nothing more is charged then.`], go: ["plan", "Pay the invoice"],
    };
  },
  ended: ({ row, stands, now }) => ({
    subject: `The ${over(stands)} of ${named(row.name)} has ended`, intro: `It ended on ${day(stands.endedAt!)}, and nobody can read the reports any more. They open again as soon as an admin chooses a plan.`,
    lines: without(stands, now), go: ["plan", "Choose a plan"],
  }),
  stopped: ({ row, stands, now }) => ({
    subject: `${named(row.name)} takes in no more visits and events`, intro: `The ${over(stands)} ended on ${day(stands.endedAt!)}, and there has been no plan since. What your sites and servers send from ${day(stands.stopsAt!)} on is turned away, and will be missing.`,
    lines: ["As soon as an admin chooses a plan, the reports open again and everything is taken in as before.", ...without(stands, now)], go: ["plan", "Choose a plan"],
  }),
  deleting: ({ row, stands, now }) => {
    // When the time to warn has become short, the data stays for longer.
    const at = new Date(Math.max(+stands.deletesAt!, +later(now, WARN_DAYS))), held = !!row.suspended_at;
    return {
      subject: `The data of ${named(row.name)} will be deleted on ${day(at)}`,
      intro: `${stands.state === "new" ? "The workspace has no plan." : `The ${over(stands)} ended on ${day(stands.endedAt!)}, and there has been no plan since.`} On ${moment(at)} we delete the workspace with everything in it: sites, visits, events, accounts and settings. That cannot be undone.`,
      lines: [
        held ? write(email => `To keep it, write to ${email} before then. The workspace is suspended, so no plan can be chosen.`) : "To keep it, choose a plan before then.",
        "To take the data along, download it on the Data tab before then.", "Everybody's own account here is deleted with it, unless they are in another workspace too.", backups(at),
      ], go: held ? ["data", "Download the data"] : ["plan", "Choose a plan"],
    };
  },
  "usage-80": ({ row, stands, usage, launch, now, fills }) => {
    const { events } = usage!, limit = stands.limit!, ceiling = ceilingIn(stands, row, usage!.month)!, more = larger(stands, events);
    return {
      subject: `${named(row.name)} has used ${Math.floor((events / limit) * 100)}% of its events for this month`, intro: `Since the month began it has taken in ${count(events)} events, and ${holder(stands)} holds ${count(limit)}.`,
      lines: [
        fills && mostly(fills), ceiling > limit ? `Nothing stops when there are more. We keep counting, and there is never a bill for extra use. Only at ${count(ceiling)} events collecting stops until ${nextMonth(now)}.${beyond(launch)}` : `At ${count(ceiling)} events visits are turned away until ${nextMonth(now)}.`,
        more && `If there are going to be more every month, choose ${thePlan(more.events)}. ${price(more)}`, outside(),
      ], go: ["plan", "See your plan"],
    };
  },
  "usage-100": ({ row, stands, usage, launch, now, fills }) => {
    const { events } = usage!, more = larger(stands, events);
    return {
      subject: `${named(row.name)} has used up the events of its ${over(stands)}`, intro: `Since the month began it has taken in ${count(events)} events, and ${holder(stands)} holds ${count(stands.limit!)}. We keep counting, and there is never a bill for extra use.`,
      lines: [
        fills && mostly(fills), more ? `Please choose ${thePlan(more.events)}. ${price(more)}` : ask(),
        `At ${count(ceilingIn(stands, row, usage!.month)!)} events collecting stops until ${nextMonth(now)}. That is a guard against loops and abuse.${beyond(launch)}`, outside(),
      ], go: ["plan", more ? "Choose a larger plan" : "See your plan"],
    };
  },
  "usage-full": about => {
    const { row, stands, usage, now, fills } = about, more = wayOut(about, true);
    const { month, events, bytes: size } = usage!, ceiling = ceilingIn(stands, row, month, true)!, others = ceilingIn(stands, row, month)!, { servers } = filled(usage!), next = nextMonth(now);
    return {
      subject: `${named(row.name)} takes in no more visits until ${next}`,
      intro: events >= ceiling ? `Since the month began it has taken in ${count(events)} events. At ${count(ceiling)} collecting stops, as a guard against loops and abuse.`
        : `Since the month began it has taken in ${count(events)} events that take up ${megabytes(size)}. At ${megabytes(ceiling * EVENT_BYTES)} collecting stops, as a guard against loops and abuse. That is ${EVENT_BYTES / 1_000} kB for each of ${count(ceiling)} events.`,
      lines: [
        fills && mostly(fills), `Visits, and everything else that browsers send, are turned away until ${next}. They will be missing from the reports.`,
        servers >= others ? "So is what your servers send with a key, and what is read from your databases." : `What your servers send with a key and what is read from your databases still comes in, until it is ${others === ceiling ? "that much" : `${count(others)} events`} by itself.`,
        more ? `As soon as you choose ${thePlan(more.events)}, collecting goes on. ${price(more)}` : ask(), outside(),
      ], go: ["plan", more ? "Choose a larger plan" : "See your plan"],
    };
  },
  /** Room was made for a launch, and nobody had to do anything for it. */
  "usage-launch": ({ row, stands, usage, now, fills }) => {
    const { month, events, bytes: size } = usage!, most = ceilingIn(stands, row, month, true)!, others = ceilingIn(stands, row, month)!, more = larger(stands, filled(usage!).all), next = nextMonth(now), large = events < others;
    return {
      subject: `${named(row.name)} went far beyond its plan, and we go on counting`,
      intro: `Since the month began it has taken in ${count(events)} events${large ? ` that take up ${megabytes(size)}` : ""}, and the plan holds ${count(stands.limit!)}. At ${count(others)} collecting would have stopped, so we made room: visits are counted up to ${count(most)} events until ${next}.`,
      lines: [
        fills && mostly(fills), "This happens by itself once a year, so that a good launch is not cut off. It costs nothing extra.", `What your servers send with a key and what is read from your databases still stops at ${count(others)} events, counted by itself.`,
        more ? `If there are going to be as many every month, choose ${thePlan(more.events)}. ${price(more)}` : ask(), outside(),
      ], go: ["plan", more ? "Choose a larger plan" : "See your plan"],
    };
  },
  /** Only what does not come from browsers has reached the end. */
  "usage-servers": about => {
    const { row, stands, usage, now } = about, others = ceilingIn(stands, row, usage!.month)!, next = nextMonth(now), more = wayOut(about, false);
    return {
      subject: `${named(row.name)} takes in nothing more from your servers until ${next}`,
      intro: `Since the month began your servers and databases have filled the room of ${count(others)} events. There we stop to take in what they send, as a guard against loops.`,
      lines: [
        `What your servers send with a key, and what is read from your databases, is turned away until ${next}. It will be missing from the reports.`, "Visits, and everything else that browsers send, are still counted.",
        more ? `As soon as you choose ${thePlan(more.events)}, it goes on. ${price(more)}` : ask(),
      ], go: ["plan", more ? "Choose a larger plan" : "See your plan"],
    };
  },
  /** Nothing else stops with them, and this says so first. */
  "bots-full": ({ row, stands, bots, now }) => {
    const more = larger(stands, bots!), next = nextMonth(now);
    return {
      subject: `${named(row.name)} counts no more visits of bots until ${next}`, intro: `Visits of people and your events are counted as before. Only the page Bots stands still: since the month began bots came ${count(bots!)} times, and ${holder(stands)} holds ${count(stands.limit!)} of their visits.`,
      lines: [`What bots fetch until ${next} will be missing there.`, more ? `As soon as you choose ${thePlan(more.events)}, their visits are counted again. ${price(more)}` : ask()], go: ["plan", more ? "Choose a larger plan" : "See your plan"],
    };
  },
  /** The first line is the subject, when more follows. */
  announcement: ({ facts: { text = "" } }) => { const [, first, rest] = /^([^\n]{1,150})\n+([^]+)$/.exec(text.trim()) ?? [, "News about the service that you use", text.trim()]; return { subject: first.trim(), intro: rest.trim(), lines: [] }; },

  closing: ({ row, facts: { by, site, until, plan } }) => {
    const at = new Date(until);
    return {
      subject: site ? `The site ${named(site)} was deleted` : `The workspace ${named(row.name)} was deleted`,
      intro: `${by ? printable(by) : "We"} deleted ${site ? `the site ${named(site)} of the workspace ${named(row.name)}` : `the workspace ${named(row.name)} with all of its sites`}. Nobody can open it any more, and it takes in nothing.`,
      lines: [`On ${moment(at)} its data is deleted for good.`, write(email => `If that was a mistake, write to ${email} before then, and we bring it back.`), plan && "Its plan ends with it. Nothing more is charged.", backups(at)],
    };
  },
  suspended: ({ row, stands, facts }) => ({
    subject: `The workspace ${named(row.name)} is suspended`, intro: `Nobody can read its reports for now, and it takes in nothing. The reason: ${printable(facts.reason || row.suspended_for || "none was given.")}`,
    lines: [
      write(email => `To sort it out, write to ${email}.`), stands.cancels && !stands.gift && `Its plan was cancelled and ends on ${day(stands.until!)}. Nothing more is charged.`,
      stands.endedAt ? `Its data is kept until ${day(stands.deletesAt!)}. Then it is deleted.` : stands.until && `When its ${over(stands)} is over, its data is kept for ${KEEP_DAYS} days and then deleted. We write to you before that.`,
      "Admins can still download the data on the Data tab, and delete the workspace there.",
    ], go: ["data", "Download the data"],
  }),
  resumed: ({ row, stands, now }) => ({
    subject: `The workspace ${named(row.name)} is open again`,
    intro: stands.endedAt ? "It has no plan, so nobody can read its reports until an admin chooses one." : "Everybody in it can read its reports again, and it takes in visits and events as before.",
    lines: [
      "What your sites and servers sent in the meantime is missing.", stands.cancels && !stands.gift && `Its plan was cancelled and ends on ${day(stands.until!)}. To keep it, take that back on the Plan tab before then.`,
      ...(stands.endedAt ? without(stands, now) : []),
    ], go: ["plan", stands.endedAt ? "Choose a plan" : stands.cancels && !stands.gift ? "Keep the plan" : "Open the workspace"],
  }),
  /** What ended with somebody who left, and what goes on, each with the page where it stands. */
  left: ({ row, facts: { by, heir, owner, ended = "[]", kept = "[]" } }) => {
    const read = (text: string) => JSON.parse(text) as { name: string; about: string; href: string | null }[], over = read(ended), on = read(kept);
    const line = (one: { name: string; about: string; href: string | null }, then: string): Line => ({ text: `${printable(`${one.name}, ${one.about}`)}. ${then}`, url: one.href ? `${publicUrl()}${one.href}` : undefined });
    const some = (list: Line[]) => [...list.slice(0, MOST), list.length > MOST && `And ${several(list.length - MOST, "more thing")} like that.`];
    return {
      subject: `${by} has left ${named(row.name)}`, intro: `They lost every site of it at once. Notes and funnels that they wrote stay.${over.length ? ` ${several(over.length, "key")} of theirs ended, so whatever used ${over.length === 1 ? "it" : "them"} is refused from now on.` : ""}`,
      lines: [owner && `${heir} owns the workspace now.`, ...some(over.map(one => line(one, "It ended."))), ...some(on.map(one => line(one, `It goes on in the name of ${heir}.`)))], go: ["people", "See who is here"],
    };
  },
  owner: ({ row, facts: { from, to, was } }) => ({
    subject: `${to} owns ${named(row.name)} now`, intro: from ? `${from} handed the workspace over and stays an admin.` : `We changed that because we were asked to.${was ? ` Before that it was ${was}, who stays an admin.` : ""}`,
    lines: ["Nobody can remove the owner or change their role. In everything else the owner is an admin like the others.", write(email => `If this is a mistake, write to ${email}.`)], go: ["people", "See who is here"],
  }),
  /** The only one that goes out when the workspace is no longer there. */
  deleted: ({ row, now, facts }) => ({
    subject: `The workspace ${named(row.name)} is deleted`, intro: `On ${moment(now)} we deleted the workspace ${named(row.name)} for good, with everything in it: sites, visits, events, accounts, leads, payments and settings.`,
    lines: [
      backups(now), `We keep the agreement about handling your data for ${AGREEMENT_YEARS} years, because we have to be able to show it.`,
      facts.byAge ? "Everybody's own account here is deleted with it, unless they are in another workspace too." : `Your own account here stays. Once it has been in no workspace for ${ALONE_DAYS} days, it is deleted.`,
    ],
  }),
};

function compose(kind: string, about: About): Mail {
  if (!Object.hasOwn(WORDS, kind)) throw new Error(`There is no message called "${kind}".`);
  const { subject, intro, lines, go } = WORDS[kind](about), { row } = about;
  return {
    subject, intro, lines: lines.filter(line => !!line).map(line => (typeof line === "string" ? { text: line } : line as Line)), ...(go ? { link: { label: go[1], url: `${publicUrl()}/workspace/${row.id}?tab=${go[0]}` } } : {}),
    why: `You get this because you ${kind === "deleted" ? "were" : "are"} an admin of the workspace ${named(row.name)}.`,
  };
}

/** What became of a message. "refused" is about this one or the addresses it went to, and "down" about every message. */
export type Outcome = "sent" | "before" | "refused" | "down";
const turnedAway = (error: unknown) => { const { code, command } = Object(error) as { code?: string; command?: string }; return code === "EMESSAGE" || (code === "EENVELOPE" && command !== "MAIL FROM"); };
/** Mail servers repeat the address in what they answer, and that has no place in a log. */
const reason = (error: unknown) => printable(error instanceof Error ? error.message : String(error)).replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, "(an address)");

/** One mail for each of them, so nobody reads the addresses of the others in it. `taken` runs as soon as the mail server took the first one. */
async function deliver(to: { email: string }[], mail: Mail, what: string, taken?: () => Promise<unknown>): Promise<Outcome> {
  let sent = 0;
  for (const { email } of to) {
    try { await sendMail(email, mail); }
    catch (error) {
      console.error(`[frondsight] ${what} was not sent:`, reason(error));
      if (turnedAway(error)) continue;
      return sent ? "sent" : "down";
    }
    if (!sent++) await taken?.();
  }
  return sent ? "sent" : "refused";
}

/** What a mail can do without. When it cannot be found out, the mail goes out all the same. */
const ifKnown = async <T>(what: string, row: WorkspaceRow, look: () => Promise<T>): Promise<T | undefined> => { try { return await look(); } catch (error) { console.error(`[frondsight] ${what} of workspace ${row.id} is not in its mail:`, reason(error)); } };
/** What a trial has seen, what a month of that would cost, and where to begin when nothing has arrived. */
async function trialOf({ id }: WorkspaceRow, now: Date): Promise<NonNullable<About["trial"]>> {
  const seen = await seenIn(id, now);
  if (!seen) return { said: "Nothing has arrived yet, so there is nothing to show you.", site: (await one<{ id: string }>("select id from frondsight.sites where workspace_id = $1 and closed_at is null order by created_at, id limit 1", [id]))?.id ?? null };
  return { said: [seenText(seen), monthly(await daysOf(id, now), dayOf(now), weight(await usageOf(id, now)))].filter(Boolean).join(" ") };
}

/**
 * Writes to every admin. With a `period` it goes out once for what it is about: its row in `notices` is written when the mail
 * server has taken the first one, and only one process at a time looks for it. After a crash in between it goes out again,
 * because a message that comes twice is better than one that never came.
 */
export async function tell(row: WorkspaceRow, kind: string, { facts = {}, period, now = new Date() }: { facts?: Record<string, string>; period?: string; now?: Date } = {}): Promise<Outcome> {
  const what = `"${kind}" for workspace ${row.id}`;
  const send = async (taken?: () => Promise<unknown>) => {
    const stands = standingOf({ ...row, suspended_at: null }, row, billingReady(), now), usage = kind.startsWith("usage-") ? await usageOf(row.id, now) : undefined;
    const mail = compose(kind, { row, now, facts, stands, usage, launch: usage && (await launchWaits(row, stands, now)) ? launchRoom(stands.limit!) : undefined,
      fills: usage && kind !== "usage-servers" ? await ifKnown("what filled the month", row, () => fillsOf(row.id, usage.month, now)) : undefined, trial: kind === "trial-ending" ? await ifKnown("what the trial has seen", row, () => trialOf(row, now)) : undefined, bots: kind === "bots-full" ? (await botMonth(row.id, now)).used : undefined });
    const outcome = await deliver(await adminsOf(row.id), mail, what, taken);
    if (outcome !== "sent" && !period) await tellOperator(`untold ${kind} ${row.id}`, `Nobody could be told by mail: ${mail.subject}. Write to the admins yourself. The command workspace ${row.id} shows who they are.`);
    return outcome;
  };
  if (!period) return send();
  const there = () => one("select 1 from frondsight.notices where workspace_id = $1 and kind = $2 and period = $3", [row.id, kind, period]);
  if (await there()) return "before";
  const outcome = (await withLease(`notice:${row.id}:${kind}`, async () => ((await there()) ? "before" : send(() => sql("insert into frondsight.notices (workspace_id, kind, period, sent_at) values ($1, $2, $3, $4) on conflict do nothing", [row.id, kind, period, now]))))) ?? "before";
  if (outcome === "down") await tellOperator("mail to customers", `On ${day(now)} the mail server took no message. Messages to customers wait, and so does every deletion that they have to be told about first. The log says why.`);
  else if (outcome === "refused" && kind === "deleting") await tellOperator(`untold ${kind} ${row.id}`, `No admin of ${named(row.name)} (${row.id}) can be told by mail that its data will be deleted, so it stays until one of them can be. Make somebody else an admin of it, or write to them and close it yourself.`);
  return outcome;
}

/**
 * Writes to every admin of a workspace, each by a mail of their own. With a `period` the message goes out once for what it is
 * about, and leaves its row in `notices`. False when nothing was sent. The text of an announcement is `facts.text`.
 */
export async function writeToAdmins(workspaceId: string, kind: string, facts: Record<string, string> = {}, period?: string, now = new Date()): Promise<boolean> {
  const row = hosted() && isUuid(workspaceId) ? await one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [workspaceId]) : undefined;
  return !!row && (await tell(row, kind, { facts, period, now })) === "sent";
}

/** The last message, to people who were the admins of a workspace that is gone. `byAge` when nobody deleted it, and its time was over. */
export const tellGone = (row: WorkspaceRow, admins: { email: string }[], now: Date, byAge: boolean): Promise<Outcome> =>
  deliver(admins, compose("deleted", { row, now, facts: byAge ? { byAge: "yes" } : {}, stands: standingOf(undefined, undefined, true, now) }), `"deleted" for workspace ${row.id}`);
/** For the operator, when that message reached nobody. It names the addresses, because nobody can look them up any more. */
export const goneNote = (row: WorkspaceRow, admins: { email: string }[], tried: boolean) => ({
  key: `untold deleted ${row.id}`,
  text: `${named(row.name)} (${row.id}) was deleted, and ${tried ? "nobody could be told by mail" : "nobody knows whether its admins were told"}. Write to them yourself: ${admins.map(admin => admin.email).join(", ")}.`,
});
