/**
 * Who tells of payments, for whoever asks from outside: how each provider is doing, whether something counts twice, and the four
 * things that can be changed about it. A key comes in here and never goes out again, in no answer, no error and no log.
 */
import { RIGHTS } from "../auth/roles.ts";
import { sql } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { count, several } from "../format.ts";
import { readAgain } from "../payments/again.ts";
import { providerBy } from "../payments/all.ts";
import { NAMED, staysHere } from "../payments/charge.ts";
import { connectProvider, disconnectProvider, providerStates, staysOut, type ProviderState } from "../payments/connect.ts";
import { oldIn, type Others } from "../payments/held.ts";
import { fromProvider, isProvider, PROVIDERS, type Provider } from "../payments/names.ts";
import { LONE } from "../payments/owner.ts";
import type { Choice } from "../payments/sold.ts";
import { countBoth, countOnce, twiceOf } from "../payments/twice.ts";
import { withoutVisit } from "../payments/without.ts";
import { choiceWords, dueWords, endWords, named, otherWords, ownPlaces, sums, twiceWords, withoutWords } from "../payments/words.ts";
import { connectStripe, disconnectStripe, missedEvents, saveStripeSecret, stripeHook, stripeState, type StripeHook, type StripeState } from "../stripe/connect.ts";
import { readStripeSoon } from "../stripe/run.ts";
import { object } from "./args.ts";
import type { Change, Report } from "./types.ts";
import { Wrong } from "./wrong.ts";

const STATES = {
  not_connected: "nobody has connected it", up_to_date: "it works, and everything until readUntil is here", reading: "what was there before it was connected is still being read, so sums are too low",
  failing: "it could not be asked the last time, and says has the reason", waiting: "the workspace takes nothing in for now, and says has the reason", webhook_only: "only the webhook of Stripe is set up, which tells of new payments and of nothing from before",
} as const;
type State = keyof typeof STATES;
/** `quiet` means that it is set up and nothing has come in the last seven days. */
type Hook = { state: "none" | "works" | "quiet" | "broken"; lastMessageAt: Date | null };

export interface PaidBy {
  provider: Provider; name: string; state: State; /** The state in a sentence, or the reason when it does not work. */ says: string; /** What is missing although it works. */ warnings: string[];
  key: { endsWith: string; endsAt: Date | null; sandbox: boolean } | null; askedAt: Date | null; readUntil: Date | null; webhook: Hook;
  payments: number; lastPaymentAt: Date | null; refunds: number; withoutVisit: number; /** They count here, and not at Stripe. */ paidThroughStripe: number; /** Null where nobody tells of them. */ subscriptions: { running: number; ended: number } | null;
}
interface Paid { provider: Provider; payments: number; refunds: number; alone: number; charged: number; last: Date | null }

const WEEK = 7 * 86_400_000, list = new Intl.ListFormat("en-GB"), page = (site: Site) => `${publicUrl()}/${site.id}/settings?tab=payments`;
const stateOf = (now: { stopped: boolean; error: string | null }, reading: boolean): State => (now.stopped ? "waiting" : now.error ? "failing" : reading ? "reading" : "up_to_date");
const saysOf = (state: State, error: string | null, again: boolean) => (error && (state === "failing" || state === "waiting") ? error : state === "reading" ? "Everything since the first day is being read, so sums are too low until that is done." : again ? "Up to date. Everything is being read once more, and nothing counts twice." : "Up to date.");

const HOOKS: Record<StripeHook["state"], Hook["state"]> = { none: "none", broken: "broken", thin: "broken", works: "works", tested: "works", silent: "quiet" };
/** Why the webhook of Stripe brings nothing. */
const brokenHook = ({ state }: StripeHook) => (state === "broken" ? "The saved signing secret of the webhook cannot be read any more, so its payments are turned away until somebody pastes it again." : "The webhook of Stripe sends the format Thin, which holds no amounts, so none of its payments count. It needs a new endpoint with the format Snapshot.");

/** Where only some products of an account count, sums are lower here than over there. The products themselves are for whoever may choose them. */
function chosenOf(site: Site, name: string, choice: Choice | null, now: number): string[] {
  const said = choice && choiceWords(choice), fresh = choice?.products.filter(product => product.fresh).length ?? 0, one = fresh === 1;
  return [...(said ? [said] : []), ...(choice?.due ? [dueWords(choice.due, site.timezone, now)] : []), ...(fresh ? [`${one ? "One product is" : `${count(fresh)} products are`} new at ${name}, and ${one ? "does" : "do"} not count here until somebody ticks ${one ? "it" : "them"} in the settings.`] : [])];
}

type Row = Omit<PaidBy, "provider" | "name" | "payments" | "lastPaymentAt" | "refunds" | "withoutVisit" | "paidThroughStripe">;
function stripeRow(site: Site, state: StripeState | undefined, hook: StripeHook, missed: string[], at: number, money: boolean): Row {
  const webhook: Hook = { state: HOOKS[hook.state], lastMessageAt: hook.at }, wrong = webhook.state === "broken" ? [brokenHook(hook)] : [];
  if (!state) {
    const only: State = hook.state === "none" ? "not_connected" : wrong.length ? "failing" : "webhook_only";
    return {
      state: only, says: only === "not_connected" ? "Not connected." : wrong[0] ?? "Only the webhook is set up. It tells of each new payment, and of nothing from before.",
      warnings: [...(webhook.state === "quiet" ? ["Nothing has come from the webhook in the last seven days."] : []), ...(missed.length ? [`Payments came in, but no ${list.format(missed)} in the last seven days. Tick ${missed.length === 1 ? "that event" : "those events"} in Stripe as well.`] : [])],
      key: null, askedAt: null, readUntil: null, webhook, subscriptions: null,
    };
  }
  const first = !!state.stage && !state.again, now = stateOf(state, first), other = state.currencies.filter(code => code !== site.currency);
  return {
    state: now, says: saysOf(now, state.error, state.again), warnings: [
      ...wrong, ...chosenOf(site, "Stripe", state.choice, at),
      ...(state.left ? [`${money ? several(state.left, "payment or refund", "payments and refunds") : "Some payments or refunds"} ${money && state.left === 1 ? "is" : "are"} left out, because this workspace had no room for the time they are from.`] : []),
      ...(other.length ? [site.convert ? `Payments in ${list.format(other)} stand apart until there is a rate for them.` : `Payments in ${list.format(other)} are left out of sums in ${site.currency}.`] : []),
      ...(!first && state.without.includes("customer_read") ? [`The key may not read customers, so a payment finds its ${site.account_noun} only when the subscription or the checkout says whose it is.`] : []),
      ...(!first && state.without.includes("dispute_read") ? ["This key cannot see disputes. Tick Payment Disputes in Stripe to have lost ones taken off."] : []),
    ],
    key: { endsWith: state.key, endsAt: null, sandbox: state.test }, askedAt: state.asked_at, readUntil: state.ok_at, webhook, subscriptions: { running: state.subscriptions, ended: state.ended },
  };
}

function otherRow(site: Site, state: ProviderState, now: number): Row {
  const at = stateOf(state, state.reading), heard = state.messages ? state.heard : null;
  return {
    state: at, says: saysOf(at, state.error, state.again), warnings: [
      ...(state.hook === "broken" ? ["The saved signing secret of the webhook cannot be read any more, so its messages are turned away until somebody pastes it again."] : []),
      ...(state.until && state.until.getTime() - now < 2 * WEEK ? [`${endWords(state.until, site.timezone, new Date(now))}.`] : []), ...chosenOf(site, PROVIDERS[state.provider], state.choice, now), ...state.without,
    ],
    key: { endsWith: state.key ?? "", endsAt: state.until, sandbox: state.test }, askedAt: state.asked, readUntil: state.ok,
    // What waits over there until it is fetched is no webhook: nothing comes in by itself, and that is no sign that something is wrong.
    webhook: { state: state.hook === "broken" ? "broken" : state.hook === "none" || state.hook === "waits" ? "none" : heard && now - heard.getTime() < WEEK ? "works" : "quiet", lastMessageAt: heard }, subscriptions: providerBy(state.provider)?.subscriptions === false ? null : { running: state.subscriptions, ended: state.ended },
  };
}

/** Every provider that there is, also those that nobody has connected. Without `money` no sentence says how many payments there are. */
export async function paidBy(site: Site, now = Date.now(), money = true): Promise<PaidBy[]> {
  const [stripe, others, hook, paid] = await Promise.all([
    stripeState(site.id), providerStates(site), stripeHook(site),
    sql<Paid>(`select e.source as provider, count(*) filter (where e.revenue > 0)::int as payments, count(*) filter (where e.name = 'refund')::int as refunds, count(*) filter (where e.revenue > 0 and ${LONE})::int as alone, count(*) filter (where e.revenue > 0 and ${NAMED})::int as charged, max(e.ts) filter (where e.revenue > 0) as last
      from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id where e.site_id = $1 and ${fromProvider("e")} group by e.source`, [site.id]),
  ]), missed = !stripe && hook.state !== "none" ? await missedEvents(site.id) : [];
  return (Object.keys(PROVIDERS) as Provider[]).map(provider => {
    const mine = paid.find(row => row.provider === provider), state = others.find(row => row.provider === provider), payments = mine?.payments ?? 0;
    const row = provider === "stripe" ? stripeRow(site, stripe, hook, missed, now, money) : state ? otherRow(site, state, now) : { state: "not_connected" as const, says: "Not connected.", warnings: [], key: null, askedAt: null, readUntil: null, webhook: { state: "none" as const, lastMessageAt: null }, subscriptions: null };
    // They stay when somebody disconnects a provider, and whoever looks for missing revenue should know where they stop.
    const says = row.state === "not_connected" && payments ? `Not connected any more. ${several(payments, "payment")} from before ${payments === 1 ? "is" : "are"} still here.` : row.says;
    return { provider, name: PROVIDERS[provider], ...row, says, payments, lastPaymentAt: mine?.last ?? null, refunds: mine?.refunds ?? 0, withoutVisit: mine?.alone ?? 0, paidThroughStripe: (staysHere(provider, { key: !!stripe, webhook: hook.state !== "none" }) && mine?.charged) || 0 };
  });
}

/** The same in the few words of `get_data_status`. It names no amount and only says where they are. Whoever may not see money does not hear how many payments there are either. */
export async function paymentStatus(site: Site, money: boolean) {
  const [rows, { found, once }] = await Promise.all([paidBy(site, Date.now(), money), twiceOf(site.id)]);
  return [...rows.filter(row => row.state !== "not_connected").map(({ name, state, says, warnings, readUntil, webhook }) => ({
    name, enabled: true, last_ok_at: readUntil ?? webhook.lastMessageAt, last_error: state === "failing" || state === "waiting" ? says : null,
    warnings: [...(state === "reading" ? ["What was there before it was connected is still being read."] : state === "webhook_only" ? [says] : []), ...warnings],
  })), ...(found?.payments ? [{ name: "Payments", enabled: true, last_ok_at: null, last_error: null, warnings: [
    `${money ? twiceWords(found).title : `Some payments came from ${ownPlaces(found.own, true)} and from ${named(found.providers)}`}, and ${once ? "still count twice" : "both are counted"}, so revenue is too high.${money ? " get_payment_connections says by how much." : ""}`,
  ] }] : [])];
}

const cents = (amounts: Record<string, number>) => Object.fromEntries(Object.entries(amounts).map(([currency, amount]) => [currency, Math.round(amount * 100) / 100]));
const OWN = { server: "server", sync: "database" } as const;

export const getPaymentConnections: Report = {
  name: "get_payment_connections", title: "Payment providers", right: "money", input: object({}),
  description: "Which companies that take payments are connected, how each of them is doing, how many payments it brought, and whether payments count twice because your own server or database tells of them as well. Ask it when revenue looks too low or too high. It never holds a key. To connect a provider, give it another key or disconnect it, send the person to open: a key is pasted there, and nobody should write it into a chat.",
  output: {
    open: { type: "string", description: "The page in the settings where a person connects and disconnects a provider." },
    providers: { type: "array", description: `Every provider that can be connected. state is ${Object.entries(STATES).map(([state, words]) => `${state} (${words})`).join(", ")}. says has the state in a sentence, and warnings what is missing although it works. key has the last four signs, the day on which the key ends, and whether it is one of a sandbox. webhook.state is none, works, quiet (nothing in the last seven days) or broken. payments, refunds and lastPaymentAt count everything that is here, also from before it was disconnected. withoutVisit are payments of buyers who stand under the number they have at the provider, because no visit and no account of them is known; where that happens to purchases of the last 30 days, warnings says why and what to do. paidThroughStripe are payments of a shop that takes cards through a Stripe account of its own: they count with the shop, so payments of Stripe leaves them out. subscriptions is null where nobody tells of them: Stripe only does with a key, and Shopify never does.` },
    ownPayments: { type: "object", description: "Payments that your server sends or your database holds. count says whether their amounts count beside those of the providers, leftOut how many amounts are left out, and onlyYours the payments that no provider knows although one was connected, with what they came to. onlyYours is null as long as nobody has looked." },
    countedTwice: { type: "object", description: "Payments that a provider and you both tell of: how many, by how much revenue is too high for that in each currency, who tells of them, and when somebody last looked. payments is 0 when nothing counts twice. Null as long as nobody has looked, which happens once a day." },
  },
  async run(site) {
    const [rows, { once, out, found }, without] = await Promise.all([paidBy(site), twiceOf(site.id), withoutVisit(site.id)]);
    // Why nobody knows what led to some purchases, in the words of the settings and without the marks around code.
    const why = (provider: Provider) => { const said = without[provider]; return said ? withoutWords(provider, said, site.account_noun, site.timezone).map(({ text, line }) => `${text}${line ? ` The line is ${line.replace(/,$/, "")}.` : ""}`.replaceAll("`", "")) : []; };
    const providers = rows.map(row => ({ ...row, warnings: [...row.warnings, ...(row.state === "not_connected" ? [] : why(row.provider))] }));
    return {
      open: page(site), providers, ownPayments: { count: !once, leftOut: out, onlyYours: found && { payments: found.alone, amounts: cents(found.aloneAmounts) } },
      countedTwice: found && { payments: found.payments, tooHighBy: cents(found.amounts), yours: found.own.map(own => OWN[own]), providers: found.providers, daysLookedAt: found.days, checkedAt: found.at, says: found.payments ? `${twiceWords(found).title}. ${twiceWords(found).text}` : "Nothing counts twice." },
    };
  },
};

const PROVIDER = { provider: { type: "string", enum: Object.keys(PROVIDERS), description: "Who takes the payments." } };
/** Marked like this it is hidden in forms and left out wherever a change is noted, and no assistant is offered the change. */
const SECRET = { type: "string", writeOnly: true, format: "password" };
const providerIn = (value: unknown): Provider => { if (!isProvider(value)) throw new Wrong("wrong_value", `provider must be one of ${Object.keys(PROVIDERS).join(", ")}.`, { field: "provider", known: Object.keys(PROVIDERS) }); return value; };
const flag = (name: string, value: unknown, fallback: boolean): boolean => { if (value === undefined) return fallback; if (typeof value !== "boolean") throw new Wrong("wrong_value", `${name} must be true or false.`, { field: name }); return value; };
const rowOf = async (site: Site, provider: Provider) => (await paidBy(site)).find(row => row.provider === provider)!;
/** In a program nobody can be asked, so the question is an error that says how to answer it. */
function question(name: string, others: Others): Wrong {
  const { title, text } = otherWords(name, others), ways = { ...(others.mixes ? {} : { keep: "to keep them" }), ...(others.keeps ? {} : { drop: "to take them out" }) }, known = Object.keys(ways);
  return new Wrong(known.length ? "missing" : "no_right", `${title}. ${text}${known.length ? ` Send ${Object.entries(ways).map(([old, what]) => `old: "${old}" ${what}`).join(", or ")}.` : ""} Nothing has changed.`, { field: "old", known });
}

export const connectPayments: Change = {
  name: "connect_payments", title: "Connect a payment provider", right: "share",
  description: "Connects a company that takes payments, or gives it another key. The key is tried first, and nothing changes when it does not work. Then everything since the first day is read in the background, and get_payment_connections says how far that is. When the key belongs to another account than the payments that are here, nothing changes until old says what becomes of those.",
  input: object({
    ...PROVIDER, key: { ...SECRET, description: "The key, best one that can only read, such as rk_live_… of Stripe. For Shopify the client secret. It is stored encrypted, and stands in no answer, no error and no log." },
    secret: { ...SECRET, description: "Only for WooCommerce: the consumer secret." }, client: { type: "string", description: "Only for Shopify: the client ID." }, shop: { type: "string", description: "Only for WooCommerce and Shopify: the address of the shop." },
    old: { type: "string", enum: ["keep", "drop"], description: "What becomes of payments that came from another account of this provider: keep them, or drop them for good, which needs the right to delete. Only needed when the answer asks for it." },
  }, ["provider", "key"]),
  async run(site, args, by, { dry, may = () => false }) {
    const provider = providerIn(args.provider), name = PROVIDERS[provider], old = oldIn(args.old), member = by.kind === "member" ? by.id : by.person ?? null, here = await rowOf(site, provider);
    if (typeof args.key !== "string" || !args.key.trim()) throw new Wrong("missing", "key is missing.", { field: "key" });
    if (args.old !== undefined && !old) throw new Wrong("wrong_value", "old must be keep or drop.", { field: "old", known: ["keep", "drop"] });
    if (old === "drop" && !may("remove")) throw new Wrong("no_right", `This would delete payments for good. It needs the right "${RIGHTS.remove.label}".`, { field: "old" });
    if (!hosted() && !may("plan")) await staysOut(provider, args.shop);
    const others = provider === "stripe" ? await connectStripe(site.id, args.key.slice(0, 300), undefined, old, dry, member) : await connectProvider(site.id, provider, args, member, publicUrl(), old, dry);
    if (others && !old) throw question(name, { ...others, keeps: !may("remove") });
    if (dry) return { dry: true, would: `${here.key ? `${name} would get this key.` : `${name} would be connected.`} ${others ? (old === "drop" ? `${several(others.others, "payment")} of the former account would be taken out for good.` : `${several(others.others, "payment")} of the former account would stay, and its subscriptions would leave.`) : here.key ? "It goes on where it is." : "Everything since your first day would be read."}` };
    // A service reads in the background. An install of one's own begins now, and nobody waits for it here.
    if (provider === "stripe" && !hosted()) void readStripeSoon(site.id).catch(error => console.error("[frondsight] first read from Stripe failed:", (error as Error).message));
    return { did: `${name} ${here.key ? "has this key now" : "is connected"}. What it brings in is read in the background.`, connection: await rowOf(site, provider) };
  },
};

export const disconnectPayments: Change = {
  name: "disconnect_payments", title: "Disconnect a payment provider", right: "share", destroys: true, evenLocked: true,
  description: "Removes the key of a provider, and its webhook. Payments and refunds that were read stay, except those of a sandbox. Subscriptions leave, because nobody would say any more when one ends. Connecting again brings them back.",
  input: object(PROVIDER, ["provider"]),
  async run(site, args, _, { dry }) {
    const provider = providerIn(args.provider), { name, state, key, payments, subscriptions, webhook } = await rowOf(site, provider);
    if (state === "not_connected") throw new Wrong("not_found", `${name} is not connected.`, { field: "provider" });
    const gone = key?.sandbox, many = (subscriptions?.running ?? 0) + (subscriptions?.ended ?? 0), hook = provider === "stripe" && webhook.state !== "none", words = (would: boolean) => [
      `${name} ${would ? "would be" : "is"} disconnected.`, gone ? `${several(payments, "payment")} from the sandbox ${would ? "would leave" : payments === 1 ? "has left" : "have left"} with it.` : payments ? `${several(payments, "payment")} ${would ? "would stay" : payments === 1 ? "stays" : "stay"}.` : "",
      many ? `${several(many, "subscription")} ${would ? "would leave" : many === 1 ? "has left" : "have left"}, because nobody would say any more when one ends.` : "", hook ? `Its webhook ${would ? "would no longer be" : "is no longer"} listened to. Remove the endpoint in Stripe too, so that it stops trying.` : "",
    ].filter(Boolean).join(" ");
    if (dry) return { dry: true, would: words(true) };
    if (provider !== "stripe") await disconnectProvider(site.id, provider);
    else { await disconnectStripe(site.id); if (hook) await saveStripeSecret(site.id, null); }
    return { did: words(false) };
  },
};

export const readPaymentsAgain: Change = {
  name: "read_payments_again", title: "Read all payments again", right: "share",
  description: "Reads everything of a provider once more since the first day, in the background, and puts right what is different. Nothing counts twice. Possible once an hour, and not while everything is being read already.",
  input: object(PROVIDER, ["provider"]),
  async run(site, args, _, { dry }) {
    const provider = providerIn(args.provider), name = PROVIDERS[provider];
    await readAgain(site.id, provider, new Date(), dry);
    if (dry) return { dry: true, would: `Everything from ${name} would be read once more. Nothing would count twice.` };
    // As above: a service has its turns, and an install of one's own begins now.
    if (provider === "stripe" && !hosted()) void readStripeSoon(site.id).catch(error => console.error("[frondsight] reading Stripe once more failed:", (error as Error).message));
    return { did: `Everything from ${name} is read once more, in the background. Nothing counts twice.` };
  },
};

export const countPaymentsOnce: Change = {
  name: "count_payments_once", title: "Count a payment once", right: "share",
  description: "For payments that a provider and your own server or database both tell of. With once: true only the amount of the provider counts, and yours arrive without theirs. The events stay. With once: false both count again. get_payment_connections says whether something counts twice.",
  input: object({ once: { type: "boolean", description: "Whether only the provider's amounts count. Default true." }, past: { type: "boolean", description: "With once: true, also take the amounts off your payments that are here already and count twice. Default true." } }),
  async run(site, args, _, { dry }) {
    const once = flag("once", args.once, true), past = flag("past", args.past, true), { told, out, found } = await twiceOf(site.id), twice = found?.payments ?? 0, sum = sums(found?.amounts ?? {});
    if (!once && args.past !== undefined) throw new Wrong("wrong_value", "past only goes with once: true.", { field: "past" });
    const own = ownPlaces(found?.own.length ? found.own : ["server", "sync"]), from = told.length ? named(told) : null, say = (would: string, does: string) => (dry ? would : does);
    const words = (once ? [
      from ? `Only payments from ${from} ${say("would count", "count")} from now on.` : `Only payments from a provider ${say("would count", "count")} from now on. None is connected, so yours go on counting until then.`,
      !twice ? "" : past ? `The amount ${say("would be", "is")} taken off ${several(twice, "payment")} from ${own}${sum ? `, so revenue ${say("would be", "is")} ${sum} lower` : ""}.` : `${several(twice, "payment")} that ${twice === 1 ? "is here and counts" : "are here and count"} twice ${say("would stay", twice === 1 ? "stays" : "stay")} as ${twice === 1 ? "it is" : "they are"}.`,
    ] : [`Payments from ${own}${from ? ` and from ${from}` : ""} ${say("would count", "count")}.`, out ? `${several(out, "amount")} of yours that ${out === 1 ? "is" : "are"} left out ${say("would be", out === 1 ? "is" : "are")} put back.` : ""]).filter(Boolean).join(" ");
    if (dry) return { dry: true, would: words };
    await (once ? countOnce(site, past) : countBoth(site));
    return { did: words };
  },
};

/** What a program can change about payments. The list of changes takes them from this file. */
export const paymentChanges: Change[] = [connectPayments, disconnectPayments, readPaymentsAgain, countPaymentsOnce];
