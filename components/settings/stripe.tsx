import Link from "next/link";
import { Fragment } from "react";
import { ConnectStripe, StripeCard, type StripeRow } from "@/components/app/stripe-card";
import { cx, Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import type { Insider } from "@/lib/auth/rights.ts";
import { hosted } from "@/lib/core/env.ts";
import { decrypt } from "@/lib/core/secret.ts";
import type { Site } from "@/lib/core/sites.ts";
import { ago, count } from "@/lib/format.ts";
import { signals } from "@/lib/ingest/signals.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { oftenWords } from "@/lib/payments/words.ts";
import { RIGHTS } from "@/lib/stripe/client.ts";
import { keyPage, missedEvents, stripeState } from "@/lib/stripe/connect.ts";
import { STAGES, stripeMinutes, type Stage } from "@/lib/stripe/run.ts";
import { standing } from "@/lib/workspace/standing.ts";
import { Locked } from "./locked";
import { StripeForm } from "./stripe-form";

/** The tab Stripe in the settings of a site. Only admins get here. */
export async function StripeSettings({ site }: { site: Site; member: Insider }) {
  const [state, origin, place] = await Promise.all([stripeState(site.id), requestOrigin(), standing(site.workspace_id)]), first = !!state?.stage && !state.again, locked = !place.reports, plan = `/workspace/${site.workspace_id}`, now = Date.now(), minutes = stripeMinutes(), page = keyPage(), rights = RIGHTS.map(right => right.name), noun = site.account_noun, other = state?.currencies.filter(code => code !== site.currency) ?? [];
  const read = (stage: Stage) => (state!.stage && STAGES.indexOf(stage) >= STAGES.indexOf(state!.stage) && !state!.counts[stage] ? null : state!.counts[stage] ?? 0);
  const row: StripeRow | undefined = state && {
    key: state.key, test: state.test, reading: first, waiting: state.waiting, error: state.error, stopped: state.stopped,
    // A service asks in the background, so this is where somebody sees that pressing the button did something.
    again: !hosted() ? "It is tried again by itself." : state.waiting ? "It is tried again in a moment." : `Last tried ${ago(state.asked_at, now).toLowerCase()}, and tried again by itself.`,
    said: first ? (state.stopped ? `Waits until this workspace ${place.collects ? "has room" : "is open"} again` : hosted() && state.error ? "Not everything has been read yet" : "Reading everything since your first day") : `${count(state.payments)} ${state.payments === 1 ? "payment" : "payments"} and ${count(state.subscriptions)} running ${state.subscriptions === 1 ? "subscription" : "subscriptions"}. ${state.again ? "Everything is being read once more" : `Asked ${ago(state.ok_at, now).toLowerCase()}`}, with the key that ends in ${state.key}.`,
    lines: first || !state.payments
      ? [{ label: "Customers", count: read("customers"), note: "Only their ids" }, { label: "Subscriptions", count: read("subscriptions") }, { label: "Checkouts", count: read("checkouts") }, { label: "Invoices", count: read("invoices") }, { label: "Payments", count: read("charges") }, { label: "Refunds", count: read("refunds") }, ...(state.without.includes("dispute_read") ? [] : [{ label: "Disputes", count: read("disputes"), note: "Only lost ones are taken off" }])]
      : [{ label: "Payments", count: state.payments }, { label: "Refunds", count: state.refunds }, { label: "Subscriptions", count: state.subscriptions + state.ended, note: `${count(state.subscriptions)} running, ${count(state.ended)} ended` }],
  };
  return <>
    <Section title="Stripe" hint={`Payments, refunds and subscriptions since your first day. ${oftenWords(minutes)} The key can only read, so nothing in Stripe can change. Names, emails and cards are never stored.`}>
      {row ? <StripeCard siteId={site.id} state={row} keyPage={page} rights={rights} locked={locked} plan={place.state === "suspended" ? undefined : plan} /> : !locked && <ConnectStripe siteId={site.id} keyPage={page} rights={rights} />}
      {locked && !row?.stopped && <Locked standing={place} workspaceId={site.workspace_id} />}
      {state && state.left > 0 && <Alert tone="warning" title={state.left === 1 ? "One payment is left out" : `${count(state.left)} payments and refunds are left out`}>There was no more room for the time {state.left === 1 ? "it is" : "they are"} from, so its sums are too low. Once <Link className={ui.link} href={plan}>your plan</Link> has more room, all of it is read again by itself.</Alert>}
      {state && other.length > 0 && <Alert tone="warning" title={`Payments in ${new Intl.ListFormat("en").format(other)} are not added up`}>{site.convert ? "They stand apart until there is a rate for them. The European Central Bank publishes rates for about thirty currencies, every working day." : <>Reports count in {site.currency}, and amounts in another currency are left out rather than mixed. {state.currencies.includes(site.currency) ? "To add them up as well, switch on “Count other currencies as well”" : `If ${other[0]} is what you sell in, make it the currency of this site`} <Link className={ui.link} href={`/${site.id}/settings`}>under Site</Link>.</>}</Alert>}
      {state && !first && state.without.includes("customer_read") && <Alert tone="info" title="The key may not read customers">So a payment finds its {noun} only when the subscription or the checkout says whose it is. To let the customer say it too, set Customers to Read in Stripe, and paste the key once more.</Alert>}
      {state && !first && state.without.includes("dispute_read") && <Alert tone="info" title="This key cannot see disputes">Tick Payment Disputes in Stripe to have lost ones taken off. It is noticed within a day, or at once when you press “Ask now”.</Alert>}
      {state && !first && state.alone > 0 && <Alert tone="info" title={state.alone === state.payments ? "No payment has a known visit yet" : `${count(state.alone)} of ${count(state.payments)} payments have no known visit`}>
        They count as revenue, and their customers stand under the number they have at Stripe. To see what led to a sale, write the visit into the metadata of the checkout as <span className={ui.code}>frondsight_visit</span>, or your own {noun} id as <span className={ui.code}>account_id</span>. Once a customer is known, their earlier payments follow by themselves.</Alert>}
    </Section>
    {(!locked || site.stripe_secret_enc) && <Webhook site={site} origin={origin} now={now} connected={!!state} every={minutes === 1 ? "a minute" : minutes === 30 ? "half an hour" : `${minutes} minutes`} />}
  </>;
}

/** Everything that a webhook can tell and that counts here. */
const EVENTS = ["invoice.paid", "checkout.session.completed", "checkout.session.async_payment_succeeded", "payment_intent.succeeded", "invoice_payment.paid", "charge.refunded", "charge.dispute.closed", "charge.dispute.funds_reinstated", "customer.created", "customer.updated"];

/** The second way. It says at once when something was paid, and knows nothing of what happened before. */
async function Webhook({ site, origin, now, connected, every }: { site: Site; origin: string; now: number; connected: boolean; every: string }) {
  const saved = site.stripe_secret_enc, missed = saved && !connected ? await missedEvents(site.id) : [];
  return <Section title="Webhook" hint={connected ? `Only needed when ${every} is too long to wait for a payment. Next to the key, nothing counts twice.` : "Tells about each payment the moment it happens, but nothing from before, and nothing about recurring revenue. The key above does both."}>
    {await heardFrom(site.id, saved, now)}
    {missed.length > 0 && <Alert tone="info" title={missed.length === 1 ? "Tick one more event in Stripe" : "Tick two more events in Stripe"}>Payments came in, but no {missed.map((name, index) => <Fragment key={name}>{index > 0 && " and no "}<span className={ui.code}>{name}</span></Fragment>)} in the last seven days. {missed.includes("payment_intent.succeeded")
      ? "With all events of the list below, payments from a form of your own count as well, and a refund finds the invoice that it belongs to." : "With it, a refund finds the invoice that it belongs to."} Until then, invoices and checkouts count as before.</Alert>}
    <details open={!!saved || undefined}><summary className={ui.link}>{saved ? "How it is set up" : "Set up a webhook"}</summary><div className={ui.stack}>
      <ol className={cx(ui.card, ui.numbered)}>
        <li>Open <a className={ui.link} href="https://dashboard.stripe.com/webhooks" target="_blank" rel="noreferrer">Webhooks</a> in Stripe and create an event destination for your own account.</li>
        <li>Take <strong>Snapshot</strong> as the payload format. Stripe suggests Thin, which holds no amounts. Then choose these events:<CodeBlock language="text" filename="Events" code={EVENTS.join("\n")} />An older version of Stripe’s API does not offer <span className={ui.code}>invoice_payment.paid</span>. Then leave it out.</li>
        <li>Choose <strong>Webhook endpoint</strong> and give it this address{!hosted() && ". Stripe has to be able to reach it, so one on your own computer does not work"}:<CodeBlock language="text" filename="Endpoint URL" code={`${origin}/api/stripe/${site.id}`} /></li>
        <li>Stripe now shows a signing secret. Paste it below.</li>
      </ol>
      {!connected && <p className={ui.hint}>Write your own {site.account_noun} id in the metadata as <span className={ui.code}>account_id</span>, on the customer, the subscription or the checkout. That is how a payment finds its {site.account_noun}. For a form of your own, it goes on the PaymentIntent.</p>}
      <StripeForm siteId={site.id} saved={!!saved} /></div></details>
  </Section>;
}

/** Whether the webhook has been heard from. A test payment that is left out on purpose should not look like a broken connection. */
async function heardFrom(siteId: string, saved: string | null, now: number) {
  if (!saved) return null;
  if (!decrypt(saved)) return <Alert tone="danger" title="The saved secret cannot be read any more">{!hosted() && "APP_SECRET on the server is not the one it was saved with. "}Until you paste the signing secret again, payments are turned away.</Alert>;
  const [[live], [test], [thin]] = await Promise.all([signals(siteId, "stripe_live"), signals(siteId, "stripe_test"), signals(siteId, "stripe_thin")]);
  if (thin && ![live, test].some(other => other && other.last_at > thin.last_at)) return <Alert tone="danger" title="Stripe sends a format without amounts">The endpoint in Stripe has the payload format Thin, so no payment is counted. Make a new one with Snapshot and paste its signing secret here.</Alert>;
  return <>
    {live ? <Alert tone="success" title="The webhook works">Last heard from: {ago(live.last_at, now).toLowerCase()}.</Alert> : !test && <Alert tone="info" title="Nothing from Stripe in the last seven days">It speaks up when a payment comes in. To try it before that, set it up in a Stripe sandbox first and pay with a test card.</Alert>}
    {test && <Alert tone={live ? "info" : "success"} title={live ? "Test payments are left out" : "The connection works"}>{live ? "" : "Stripe has only sent test events so far. "}Test payments never count as revenue.</Alert>}
  </>;
}
