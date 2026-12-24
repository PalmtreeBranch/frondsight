import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { AskAdmin } from "@/components/app/ask-admin";
import { LinkButton } from "@/components/app/link-button";
import { Notice } from "@/components/app/notice";
import { cx, Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { isPublic } from "@/lib/checks.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { ago, count, date, several } from "@/lib/format.ts";
import { PAYMENT_PROVIDERS, providerBy } from "@/lib/payments/all.ts";
import { alsoAt, type Also } from "@/lib/payments/also.ts";
import { hookAddress, providerStates, type ProviderState } from "@/lib/payments/connect.ts";
import { fromProvider, PROVIDERS, SELDOM, TRIED, type Provider } from "@/lib/payments/names.ts";
import type { PaymentProvider } from "@/lib/payments/types.ts";
import { withoutVisit, type Without } from "@/lib/payments/without.ts";
import { choosesWords, mayChoose, type Choice, type Chooser } from "@/lib/payments/sold.ts";
import { chargedWords, choiceWords, dueWords, endWords, freshWords, NAMELESS, ordersWords, tabWords, withoutWords } from "@/lib/payments/words.ts";
import { RIGHTS } from "@/lib/stripe/client.ts";
import { keyPage, missedEvents, stripeHook, stripeState, type StripeHook, type StripeState } from "@/lib/stripe/connect.ts";
import { STAGES, stripeMinutes, type Stage } from "@/lib/stripe/run.ts";
import { refusal } from "@/lib/usage/meter.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";
import { Locked } from "./locked";
import { Copyable, PaymentCard, type Badges, type Guide, type Help, type HookRow, type PaymentRow } from "./payment-card";
import styles from "./payments.module.css";
import { TakenOut } from "./out";
import { CountedTwice } from "./twice";

const WEEK = 7 * 86_400_000, list = new Intl.ListFormat("en-GB"), code = (text: string) => <span className={ui.code}>{text}</span>;

const guideOf = (provider: PaymentProvider, test = false): Guide => ({
  id: provider.id, name: provider.name, fields: [...provider.fields], page: provider.keyPage(test), make: /token/i.test(provider.fields[0].label) ? "Make a token" : "Make a key",
  steps: [...(provider.quick ?? provider.steps(test))], byHand: provider.quick ? provider.steps(test) : [], untried: !TRIED.includes(provider.id),
});
const stripeGuide = (test = false): Guide => ({
  id: "stripe", name: "Stripe", fields: [{ name: "key", label: "Restricted key", example: "rk_live_…", secret: true }], page: keyPage(test), make: "Make a key", untried: false,
  steps: ["What the key needs is ticked already, and it can only read, so nothing in Stripe can change. Leave the page as it is, and press Create key.", "Copy the key, and paste it here."],
  byHand: ["In Stripe, open Developers, API keys, and press Create restricted key.", `Set these to Read, and leave everything else at None: ${list.format(RIGHTS.map(right => right.name))}.`, "Press Create key, copy it, and paste it here."],
});

/** What is here of each provider, also of one that was disconnected long ago. */
interface Paid { payments: number; first: Date; last: Date; currencies: string[] }
async function paidAt(siteId: string): Promise<Partial<Record<Provider, Paid>>> {
  const rows = await sql<{ source: Provider; currency: string | null; n: number; first: Date; last: Date }>(`select e.source, e.currency, count(*)::int as n, min(e.ts) as first, max(e.ts) as last from frondsight.events e where e.site_id = $1 and ${fromProvider("e")} and e.revenue > 0 group by 1, 2 order by 3 desc, 2`, [siteId]), found: Partial<Record<Provider, Paid>> = {};
  for (const { source, currency, n, first, last } of rows) {
    const had = found[source], add = currency ? [currency] : [];
    found[source] = had ? { payments: had.payments + n, first: first < had.first ? first : had.first, last: last > had.last ? last : had.last, currencies: [...had.currencies, ...add] } : { payments: n, first, last, currencies: add };
  }
  return found;
}

/** The part of a sentence that says how far the first read has come. Some are read from the newest payment back, and some from the first one on. */
function soFar(paid: Paid | undefined, timezone: string, now: number): string {
  if (!paid) return "No payment so far.";
  const [from, to] = [paid.first, paid.last].map(at => date(at, timezone));
  return `${several(paid.payments, "payment")} so far, ${from === to || now - paid.last.getTime() < WEEK ? `back to ${from}` : `from ${from} to ${to}`}.`;
}

/** What both kinds of connections have, for the sentence that says how one is doing. */
interface Going { reading: boolean; again: boolean; waiting: boolean; stopped: boolean; error: string | null; subscriptions: number; asked: Date | null; key: string | null }
interface Around { site: Site; member: Chooser; editable: boolean; now: number; minutes: number; origin: string; /** What the workspace needs before anything is read again. */ needs: string; paid: Partial<Record<Provider, Paid>>; without: Partial<Record<Provider, Without>>; also: Also[] }

/** It is asked right now or in a moment. The answer can take a while after that, and until then the page looks again. */
const asking = (asked: Date | null, ok: Date | null, now: number) => !asked || ((!ok || ok < asked) && now - asked.getTime() < 120_000);

function said(state: Going, paid: Paid | undefined, { site, editable, now, needs }: Around, start = ""): string {
  const had = `${several(paid?.payments ?? 0, "payment")}${state.subscriptions ? ` and ${several(state.subscriptions, "running subscription")}` : ""}.`, far = start || soFar(paid, site.timezone, now), key = editable && state.key ? `, with the key that ends in ${state.key}` : "";
  if (state.stopped) return `${state.reading ? far : had} ${needs}`;
  // Where a page asks nobody itself, this is where somebody sees that pressing the button did something.
  if (state.error) return `${state.reading ? `Not everything is here yet. ${far}` : had} ${state.waiting ? "It is tried again in a moment" : `Last tried ${ago(state.asked, now).toLowerCase()}, and tried again by itself`}${key}.`;
  if (state.reading) return `Reading everything since your first day. ${far}`;
  return `${had} ${state.again ? "Everything is being read once more" : state.waiting ? "Asking now" : `Asked ${ago(state.asked, now).toLowerCase()}`}${key}.`;
}
const badgesOf = (state: Going, more: { test: boolean; ends?: boolean; untried?: boolean }): Badges => [
  state.stopped ? { label: "Waiting", tone: "warning" } : state.error ? { label: "Failing", tone: "danger" } : more.ends ? { label: "Ends soon", tone: "warning" } : state.reading ? { label: "Reading", tone: "info" } : { label: "On", tone: "success" },
  ...(more.test ? [{ label: "Sandbox" }] : []), ...(more.untried ? [{ label: "Test version" }] : []),
];
/** When there may be something new to show. A service gives everybody a turn after the other, so there it is not more often than that. A failure stands until the next try, and nothing moves in a workspace that is closed or full. */
const everyOf = (state: Going): number | null => (state.stopped ? null : state.waiting || (state.reading || state.again) && !state.error ? (hosted() ? 5_000 : 2_000) : state.error ? 30_000 : null);
/** Several sites count one account. That is right for two views of one shop, and for two shops each of them counts products of its own. */
function alsoWords(provider: Provider, choice: Choice | null, may: boolean, { also }: Around): string[] {
  const there = also.filter(item => item.provider === provider), some = there.filter(item => item.chose).map(item => item.name), whole = there.filter(item => !item.chose).map(item => item.name), mine = !!choice && !choice.all;
  return there.length ? [`This ${PROVIDERS[provider]} account is also connected to ${list.format(there.map(item => item.name))}. ${
    mine ? (whole.length ? `${list.format(whole)} ${whole.length === 1 ? "counts" : "count"} all of its payments, and so also those that count here.` : "Each of these sites counts what was chosen for it.")
    : some.length ? `${list.format(some)} ${some.length === 1 ? "counts" : "count"} only some of its products. This site counts all of them, and so also those that count there.`
    : `${there.length === 1 ? "Both" : "All of these"} sites count all of its payments.${may && choice && !choice.crowded ? " If each of them sells products of its own, choose under Manage which ones count here." : ""}`}`] : [];
}
/** What the choice of products adds to a row. Which products there are is only for whoever may choose, and an editor who may not reads who can. */
function chosen(provider: Provider, { choice, by }: Pick<ProviderState, "choice" | "by">, { site, member, editable, now, also }: Around) {
  const said = choice && choiceWords(choice), may = editable && mayChoose(member, by), fresh = may && choice ? choice.products.filter(product => product.fresh).map(({ id, name }) => name ?? id) : [];
  return {
    notes: [...(said ? [said] : []), ...(choice?.due ? [dueWords(choice.due, site.timezone, now)] : [])], helps: fresh.length ? [{ ...freshWords(PROVIDERS[provider], fresh), choose: true }] : [],
    choice: may ? choice : null, chooses: editable && !may && choice ? <>{choosesWords(PROVIDERS[provider])} <AskAdmin workspace={site.workspace_id} /></> : null,
    nameless: NAMELESS[provider] ?? null, shared: may && !!choice?.all && !choice.crowded && also.some(item => item.provider === provider),
  };
}
const subscribed = ({ subscriptions, ended }: { subscriptions: number; ended: number }) => ({ label: "Subscriptions", count: subscriptions + ended, ...(subscriptions + ended ? { note: `${count(subscriptions)} running, ${count(ended)} ended` } : {}) });
/** Which purchases nobody knows the visit of, with what to do about it. */
function unknown(provider: Provider, { site, without: { [provider]: found } }: Around): ReactNode[] {
  const words = found ? withoutWords(provider, found, site.account_noun, site.timezone) : [];
  return words.map(({ text, line }, index) => <Fragment key={`unknown ${index}`}>{text.split("`").map((part, at) => (at % 2 ? <span key={at} className={cx(ui.code, styles.word)}>{part}</span> : part))}{line && <Copyable value={line} />}{index === words.length - 1 && <> <Link className={ui.link} href="/docs/payments#how-a-payment-finds-its-visit">How a payment finds its visit</Link></>}</Fragment>);
}
const bought = ({ purchases, alone, since }: Without) => ({ label: `Purchases ${since ? "since the first visit" : "of the last 30 days"}`, count: purchases, note: alone ? `${count(alone)} without a visit` : "All with a known visit" });

/** Everything that a webhook of Stripe can tell and that counts here. */
const EVENTS = ["invoice.paid", "checkout.session.completed", "checkout.session.async_payment_succeeded", "payment_intent.succeeded", "invoice_payment.paid", "charge.refunded", "charge.dispute.closed", "charge.dispute.funds_reinstated", "customer.created", "customer.updated"];
const WAIT = (name: string) => `Nothing has come in the last seven days. It speaks up with the next payment. If somebody has paid since you set it up, check the address in ${name}.`;
const PASTE: Help = { title: "The saved secret of the webhook cannot be read any more", text: "Its messages are turned away. Paste the secret again, where the webhook is set up." };
const failed = (name: string, { error, stopped }: Going): Help[] => (error && !stopped ? [{ title: `${name} could not be read`, text: error, bad: true }] : []);

function stripeWebhook(site: Site, { state, at, tests }: StripeHook, connected: boolean, { now, minutes, origin }: Around): HookRow {
  const address = `${origin}/api/stripe/${site.id}`;
  return {
    set: state !== "none", made: null, address, events: EVENTS, secret: null, ours: false, reachable: isPublic(origin), example: "whsec_…",
    said: state === "works" ? `It works. The last message came ${ago(at, now).toLowerCase()}.${tests ? " Test payments are left out, because they never count as revenue." : ""}` : state === "tested" ? "It works. Stripe has only sent test events so far, and those never count as revenue." : state === "silent" ? WAIT("Stripe") : null,
    intro: connected ? `Only needed when ${minutes === 1 ? "a minute" : `${minutes} minutes`} is too long to wait for a payment. Next to the key, nothing counts twice.` : "It tells of each payment the moment it happens, but of nothing from before, and of no subscriptions. The key above does both.",
    steps: [
      "Open https://dashboard.stripe.com/webhooks and create an event destination for your own account.", "Take Snapshot as the payload format. Stripe suggests Thin, which holds no amounts.",
      "Choose the events that stand here. An older version of Stripe does not offer invoice_payment.paid. Then leave it out.", `Choose Webhook endpoint, and give it this address: ${address}`, "Stripe now shows a signing secret. Copy it and paste it here.",
    ],
    // Without the key a payment finds its account only through the message.
    after: connected ? null : `Write your own ${site.account_noun} id into the metadata as account_id, on the customer, the subscription or the checkout. That is how a payment finds its ${site.account_noun}. For a form of your own, it goes on the PaymentIntent.`,
  };
}

function stripeRow(state: StripeState | undefined, hook: StripeHook, missed: string[], around: Around): PaymentRow {
  const { site, paid: { stripe: paid }, without, editable } = around, guide = stripeGuide(state?.test), on = hook.state !== "none", noun = site.account_noun;
  const helps: Help[] = [
    ...(hook.state === "broken" ? [PASTE] : hook.state === "thin" ? [{ title: "The webhook in Stripe tells of no payment", text: "Its payload format is Thin, which holds no amounts. Make a new one with Snapshot, and paste its signing secret." }] : []),
    ...(missed.length ? [{ title: "The webhook in Stripe does not tell of everything", text: <span>Payments came in, but no {missed.map((name, index) => <span key={name}>{index > 0 && " and no "}{code(name)}</span>)} in the last seven days. Tick {missed.length === 1 ? "that event" : "those events"} in Stripe as well. {missed.includes("payment_intent.succeeded") ? "Then payments from a form of your own count too, and a refund finds the invoice that it belongs to." : "Then a refund finds the invoice that it belongs to."}</span> }] : []),
  ];
  const webhook = editable ? stripeWebhook(site, hook, !!state, around) : null;
  if (!state) return {
    guide, shop: null, connected: on, key: false, choice: null, chooses: null, nameless: null, shared: false, badges: !on ? [] : hook.state === "broken" || hook.state === "thin" ? [{ label: "Failing", tone: "danger" }] : [{ label: "Webhook only" }], helps, notes: [], hook: webhook, sandbox: false, every: null, reads: [],
    said: on ? `Only its webhook is set up. It tells of new payments, and of nothing from before.${paid ? ` ${several(paid.payments, "payment")} so far.` : ""}` : notConnected(paid),
  };
  const first = !!state.stage && !state.again, going: Going = { ...state, reading: first, asked: state.asked_at, waiting: asking(state.asked_at, state.ok_at, around.now) }, early = !paid && (state.counts.subscriptions ? `${several(state.counts.subscriptions, "subscription")} so far, and then the payments.` : state.counts.customers ? `${several(state.counts.customers, "customer")} so far, and then the payments.` : "");
  const read = (stage: Stage) => (state.stage && STAGES.indexOf(stage) >= STAGES.indexOf(state.stage) && !state.counts[stage] ? null : state.counts[stage] ?? 0), orders = ordersWords(state.orders), some = chosen("stripe", state, around);
  return {
    ...some, guide, shop: null, connected: true, key: true, badges: badgesOf(going, state), said: said(going, paid, around, early || undefined), hook: webhook, sandbox: state.test, every: everyOf(going),
    helps: [
      ...failed("Stripe", going), ...helps, ...some.helps,
      ...(state.left ? [{ title: `${state.left === 1 ? "One payment is" : `${count(state.left)} payments and refunds are`} left out`, text: `This workspace had no room for the time ${state.left === 1 ? "it is" : "they are"} from, so its sums are too low. Once the plan has more room, all of it is read again by itself.` }] : []),
    ],
    notes: [
      ...some.notes, ...(orders ? [orders] : []), ...alsoWords("stripe", state.choice, !!some.choice, around),
      ...(!first && state.without.includes("customer_read") ? [`The key may not read customers, so a payment finds its ${noun} only when the subscription or the checkout says whose it is. To let the customer say it too, set Customers to Read in Stripe, and paste the key once more.`] : []),
      ...(!first && state.without.includes("dispute_read") ? ["This key cannot see disputes, so lost ones are not taken off. Tick Payment Disputes in Stripe for that. It is noticed within a day, or at once when you press Ask now."] : []),
      ...(first ? [] : unknown("stripe", around)),
    ],
    reads: first || !state.payments
      ? [{ label: "Customers", count: read("customers"), note: "Only their ids" }, { label: "Subscriptions", count: read("subscriptions") }, { label: "Checkouts", count: read("checkouts") }, { label: "Invoices", count: read("invoices") }, { label: "Payments", count: read("charges") }, { label: "Refunds", count: read("refunds") }, ...(state.without.includes("dispute_read") ? [] : [{ label: "Disputes", count: read("disputes"), note: "Only lost ones are taken off" }])]
      : [{ label: "Payments", count: state.payments }, ...(without.stripe ? [bought(without.stripe)] : []), { label: "Refunds", count: state.refunds }, subscribed(state)],
  };
}

/** How soon a message comes where we made the address for it over there. Nobody reaches an install on somebody's own computer, so there the messages wait until we ask. */
const howSoon = (name: string, hook: ProviderState["hook"], reachable: boolean) => (hook === "made" ? `${name} says at once when somebody pays.` : hook !== "waits" ? null
  : reachable ? `What ${name} has to say waits over there, and is fetched each time it is asked. Paste the key once more, and it tells us at once.` : `${name} cannot reach this address. What it has to say waits over there, and is fetched each time it is asked.`);

function otherRow(state: ProviderState, around: Around): PaymentRow {
  const { site, now, minutes, origin, editable, paid: { [state.provider]: paid }, without: { [state.provider]: without } } = around, provider = providerBy(state.provider)!, { hook } = provider, going: Going = { ...state, waiting: asking(state.asked, state.ok, now) }, ends = !!state.until && state.until.getTime() - now < 2 * WEEK, address = hookAddress(origin, site.id, provider.id);
  // A message comes within seconds. So a payment that is newer than the last sign of life came without one.
  // Where the secret is made here, it is there from the start, and only a message shows that somebody has set up a webhook.
  const set = state.hook === "set" && (!hook.ours || state.messages > 0), missing = set && !!paid && paid.last.getTime() - state.heard.getTime() > 900_000, broken = state.hook === "broken" && !hook.ours, some = chosen(provider.id, state, around), made = howSoon(provider.name, state.hook, isPublic(origin));
  return {
    ...some, guide: guideOf(provider, state.test), shop: state.name, connected: true, key: true, badges: badgesOf(going, { test: state.test, ends, untried: !TRIED.includes(provider.id) }), said: said(going, paid, around), sandbox: state.test, every: everyOf(going),
    helps: [
      ...failed(provider.name, state), ...(ends && !state.error ? [{ title: endWords(state.until!, site.timezone, new Date(now)), text: "Make a new one, and paste it under Use another key." }] : []),
      ...(broken ? [PASTE] : missing ? [{ title: "Somebody has paid, and the webhook said nothing about it", text: `Payments are read without it as well, only later. Check the address in ${provider.name}.` }] : []),
      ...some.helps,
    ],
    notes: [
      ...some.notes, ...(state.charged ? [chargedWords(state.charged, state.payments)] : []), ...alsoWords(provider.id, state.choice, !!some.choice, around), ...state.without,
      ...(state.reading ? [] : unknown(provider.id, around)),
      ...(hosted() && SELDOM.includes(state.provider) && !state.stopped && ["none", "broken"].includes(state.hook) ? [`${provider.name} counts the questions of all our customers together, so it is asked every ${minutes} minutes only. With its webhook a payment is here at once.`] : []),
    ],
    hook: !editable ? null : {
      set: set || broken, made, address, events: [...hook.events], secret: state.secret, ours: !!hook.ours, reachable: isPublic(origin), example: null, after: null,
      said: state.messages && now - state.heard.getTime() < WEEK ? `It works. The last message came ${ago(state.heard, now).toLowerCase()}.` : set && !missing ? (state.messages || now - state.heard.getTime() > WEEK ? WAIT(provider.name) : "Nothing has come yet. It speaks up with the next payment.") : null,
      intro: made ? null : `Only needed when ${minutes === 1 ? "a minute" : `${minutes} minutes`} is too long to wait for a payment. Next to the key, nothing counts twice.`,
      steps: hook.words(address, state.test),
    },
    reads: [{ label: "Payments", count: state.payments }, ...(without && !state.reading ? [bought(without)] : []), { label: "Refunds", count: state.refunds }, ...(provider.subscriptions === false ? [] : [subscribed(state)])],
  };
}
/** They stay when somebody disconnects a provider, and whoever looks for missing revenue should know where they stop. */
const notConnected = (paid: Paid | undefined) => (paid ? `${several(paid.payments, "payment")} from before ${paid.payments === 1 ? "is" : "are"} still here.` : null);
const freeRow = (provider: PaymentProvider, paid: Paid | undefined): PaymentRow => ({ guide: guideOf(provider), shop: null, connected: false, key: false, badges: [], said: notConnected(paid), helps: [], notes: [], hook: null, sandbox: false, every: null, reads: [], choice: null, chooses: null, nameless: null, shared: false });

/** Everybody who takes payments for this site, one row for each, and those that are connected first. Whoever may not connect anything sees how it stands. */
export async function PaymentSettings({ site, member, origin, open, account = "" }: { site: Site; member: Insider; origin: string; /** Whose payments a link wants to take out. */ account?: string; /** The provider that a link is about. */ open?: string }) {
  const editable = can(member.role, "share"), now = Date.now(), minutes = stripeMinutes();
  const [stripe, others, hook, place, no, paid, without, also] = await Promise.all([stripeState(site.id), providerStates(site), stripeHook(site), standing(site.workspace_id), hosted() ? refusal(site, "payments") : undefined, paidAt(site.id), withoutVisit(site.id, now), alsoAt(site, member.id)]);
  const locked = !place.reports, plans = `/workspace/${site.workspace_id}`, around: Around = { site, member, editable, now, minutes, origin, paid, without, also, needs: `Waits until this workspace ${place.collects ? "has room" : "is open"} again.` };
  const missed = !stripe && site.stripe_secret_enc ? await missedEvents(site.id) : [], first = stripeRow(stripe, hook, missed, around), rows = [...(first.connected ? [first] : []), ...others.map(state => otherRow(state, around))];
  const free = [...(first.connected ? [] : [first]), ...PAYMENT_PROVIDERS.filter(({ id }) => !others.some(state => state.provider === id)).map(provider => freeRow(provider, paid[provider.id]))], shown = editable && !locked ? [...rows, ...free] : rows;
  // Amounts in several currencies are not one number. What a rate is known for has been turned into that of the site already.
  const foreign = [...new Set(Object.values(paid).flatMap(({ currencies }) => currencies))].filter(currency => currency !== site.currency), home = Object.values(paid).some(({ currencies }) => currencies.includes(site.currency));
  return <>
    <CountedTwice site={site} editable={editable} />
    <Section title="Payment providers" hint={tabWords(minutes)}>
      {locked ? can(member.role, "plan") ? <Locked standing={place} workspaceId={site.workspace_id} /> : <p className={ui.muted}>{lockedText(place)}</p> : no && rows.length > 0 && <Notice tone="warning" title="Nothing is read right now" action={<LinkButton href={plans} variant="secondary">See the plans</LinkButton>}>{no.text}</Notice>}
      {shown.length > 0 && <div className={ui.group}>
        {shown.map(row => <PaymentCard key={row.guide.id} siteId={site.id} row={row} editable={editable} locked={locked} first={open === row.guide.id} />)}
        {editable && !locked && <div className={styles.provider}><div className={styles.head}><div className={styles.names}><strong>Another one</strong></div><LinkButton href="/docs/selling#another-provider-or-invoices-of-your-own" plain variant="secondary">How it works</LinkButton></div>
          <div className={styles.text}><p>An app store, Lemon Squeezy, a bank: your server can send the payments that anybody else takes, and they count in the same way.</p></div></div>}
      </div>}
      {!editable && !locked && <>{!rows.length && <p className={ui.muted}>No provider is connected.</p>}<p className={ui.hint}>Something to connect or to change here? <AskAdmin workspace={site.workspace_id} right="share" /></p></>}
      {foreign.length > 0 && <Alert tone="warning" title={`Payments in ${list.format(foreign)} are not added up`}>{site.convert ? "They stand apart until there is a rate for them. The European Central Bank publishes rates for about thirty currencies, every working day." : <>Reports count in {site.currency}, and amounts in another currency are left out rather than mixed. {home ? "To add them up as well, switch on “Count other currencies as well”" : `If ${foreign[0]} is what you sell in, make it the currency of this site`} <Link className={ui.link} href={`/${site.id}/settings`}>under Site</Link>.</>}</Alert>}
    </Section>
    <TakenOut site={site} role={member.role} account={account} />
  </>;
}
