import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { cx } from "@/components/app/ui";
import { publicMetadata } from "@/components/public/metadata.ts";
import { Figures, Offer, Start } from "@/components/public/offer";
import page from "@/components/public/page.module.css";
import styles from "@/components/public/pricing.module.css";
import { CEILING, LARGER, LIFTED, plans } from "@/lib/billing/plans.ts";
import { hosted } from "@/lib/core/env.ts";
import { count } from "@/lib/format.ts";
import { facts, word } from "@/lib/legal/facts.ts";
import { billingReady, signupOpen, supportEmail } from "@/lib/operator.ts";

export const dynamic = "force-dynamic";
export function generateMetadata() {
  if (!hosted()) return {};
  return publicMetadata("/pricing", "Pricing", billingReady() ? `${plans.map(plan => `${count(plan.events)} events a month for €${plan.month}`).join(", ")}. ${facts().trial}` : signupOpen() ? `${facts().price} ${facts().over}` : `${NOTHING}.`);
}

/** For a service that is not ready. One that has no plans on purpose says so. */
const NOTHING = "Nothing can be bought here yet";
/** Made up, to show how to count. */
const EXAMPLE = [["10,000 visits with four pages each", 40_000], ["500 people who do 100 things that you track", 50_000], ["200 leads and payments", 200]] as const;

/** What a plan costs, and the answer to everything that somebody asks before they pay. What does not apply on this install is left out. */
export default function Pricing() {
  if (!hosted()) notFound();
  const fact = facts(), paid = billingReady(), email = supportEmail(), [smallest] = plans;
  const together = EXAMPLE.reduce((sum, [, events]) => sum + events, 0), fits = plans.find(plan => plan.events >= together)!, most = [...plans, ...LARGER].at(-1)!;
  return <div className={page.page} data-arc-density="comfortable">
    <Offer heading="h1" id="title" title={paid ? `From €${smallest.month} a month, and never a bill for extra use` : signupOpen() ? fact.price.slice(0, -1) : NOTHING} lead={paid ? "Every size has everything: sources, leads, revenue, funnels, retention, journeys, alerts and a live view. You choose by how many events you send." : signupOpen() ? fact.over : undefined} />

    {paid && <section className={cx(page.inside, styles.events)} aria-labelledby="events">
      <h2 id="events">What an event is, and how many you need</h2>
      <div className={page.text}>
        <p>{fact.counted}</p>
        <p>{fact.free}</p>
        <p>{fact.bots}</p>
        <p>Not sure how many you have? The trial shows it after a few days.</p>
      </div>
      <Figures label="An example">
        <thead><tr><th scope="col">For example, in one month</th><th scope="col">Events</th></tr></thead>
        <tbody>
          {EXAMPLE.map(([what, events]) => <tr key={what}><th scope="row">{what}</th><td>{count(events)}</td></tr>)}
          <tr data-total=""><th scope="row">Together</th><td>{count(together)}</td></tr>
          <tr><th scope="row">The plan for €{fits.month} a month has room for</th><td>{count(fits.events)}</td></tr>
        </tbody>
      </Figures>
    </section>}

    {paid && <section className={cx(page.inside, styles.more)} aria-labelledby="more">
      <h2 id="more">What happens when you send more</h2>
      <ol className={styles.line}>
        <li><h3>The month begins</h3><p>{fact.month}</p></li>
        <li><h3>You reach your plan, for example {count(smallest.events)} events</h3><p>{fact.over}</p><p>{fact.slowed}</p></li>
        <li><h3>You reach {word(CEILING)} times your plan</h3><p>{fact.ceiling}</p><p>{fact.size}</p><p>{fact.gaps}</p></li>
        <li><h3>Once a year, up to {word(LIFTED)} times your plan</h3><p>{fact.launch}</p></li>
      </ol>
    </section>}

    <section className={cx(page.inside, styles.answers)} aria-labelledby="answers">
      <h2 id="answers">{paid ? "Trying, paying and leaving" : "What you get"}</h2>
      <div className={styles.list}>
        {paid && <>
          <Answer to="What can I try, and for how long?"><p>{fact.trial} {fact.trialRoom}</p><p>{fact.trialOnce}</p></Answer>
          <Answer to="What happens after the trial?"><p>{fact.trialEnds}</p><p>{fact.ended}</p></Answer>
          <Answer to="When do I pay, and to whom?"><p>{fact.trialPlan}</p><p>{fact.renews}</p>{fact.seller && <p>{fact.seller}</p>}</Answer>
          <Answer to="Where do I find my invoices?"><p>{fact.invoices}</p></Answer>
          <Answer to="Can I change my plan?"><p>{fact.change}</p></Answer>
          <Answer to="Can I cancel?"><p>{fact.cancel}</p><p>{fact.refund}</p></Answer>
          <Answer to="What if a payment fails?"><p>{fact.failed}</p></Answer>
          {email && <Answer to={`What if I have more than ${count(most.events)} events a month?`}><p>Write to <a href={`mailto:${email}`}>{email}</a>, and say how many events you have.</p></Answer>}
        </>}
        <Answer to="How many sites and people can I have?"><p>{fact.room} {fact.people}</p></Answer>
        <Answer to="How far back do my reports go?"><p>{fact.history}</p>{fact.past && <p>{fact.past}</p>}</Answer>
        <Answer to="What happens to my data when I leave?"><p>{fact.leave}</p><p>{fact.export}</p></Answer>
        <Answer to="Who can sign up?"><p>{fact.business}</p><p>{fact.alone}</p></Answer>
        <Answer to="Can I read how it works first?"><p>Yes. The <a href="/docs">docs</a> explain every page, every setting and the API, and you need no account to read them.</p></Answer>
        {fact.support && <Answer to="Who helps when I am stuck?"><p>{fact.support}</p></Answer>}
        <p>The <a href="/terms">terms</a> say all of this in full. They are what counts.</p>
        {email && <p>Something is missing? <a href={`mailto:${email}`}>Write to us</a>.</p>}
      </div>
      {paid && <div className={styles.again}><Start /></div>}
    </section>
  </div>;
}

const Answer = ({ to, children }: { to: string; children: ReactNode }) => <div><h3>{to}</h3><div>{children}</div></div>;
