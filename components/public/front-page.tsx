import type { Metadata } from "next";
import { cx, ui } from "@/components/app/ui";
import { plans } from "@/lib/billing/plans.ts";
import { publicUrl } from "@/lib/core/env.ts";
import { facts, NO_BACKUPS, word } from "@/lib/legal/facts.ts";
import { billingReady, exampleLink, operator } from "@/lib/operator.ts";
import { MODELS } from "@/lib/query/attribution-math.ts";
import { PublicFrame } from "./frame";
import page from "./page.module.css";
import styles from "./front-page.module.css";
import { publicMetadata } from "./metadata.ts";
import { Offer, Start } from "./offer";
import { TITLE } from "./pages.ts";
import { Picture } from "./picture";
import { alert, monday, way } from "./pictures.ts";

const WHAT = "FrondSight is analytics for software that is sold by subscription. It follows a visitor from the ad or search that brought them, through signup, to the invoices they pay.";
/** Its last annex lists the companies that handle data, so where a sentence about them names it, the name leads there. */
const AGREEMENT = "data processing agreement";
export const frontMetadata = (): Metadata => publicMetadata("/", { absolute: `FrondSight: ${TITLE.charAt(0).toLowerCase()}${TITLE.slice(1)}` }, WHAT);

/** What visitors of a hosted install see at "/": the way of one customer down the page, and at each station what FrondSight shows about all of them. */
export function FrontPage() {
  const fact = facts(), where = [fact.region, fact.companies, operator()?.backupDays === 0 && NO_BACKUPS].filter(Boolean).join(" "), [before, after] = where.split(AGREEMENT);
  const example = exampleLink();
  return <PublicFrame>
    <div className={page.page} data-arc-density="comfortable">
      <section className={page.field} aria-labelledby="title"><div className={cx(page.inside, styles.hero)}>
        <h1 id="title">{TITLE}</h1>
        <div className={styles.what}><p>{WHAT}</p><Start />{example && <a className={styles.example} href={example}>See a live example</a>}</div>
        <figure className={styles.way}>
          <ol>{way.map((mark, i) => <li key={i} data-mark={i < way.length - 2 ? undefined : ""}><span>Day {mark.day}</span><p><strong>{mark.title}</strong>{mark.detail}</p></li>)}</ol>
          <figcaption>One customer of our demo, a made-up answering service for restaurants. A visitor is recognised on another day only if they agreed.</figcaption>
        </figure>
      </div></section>

      <div className={cx(page.inside, styles.road)}>
        <section className={styles.station} aria-labelledby="found">
          <h2 id="found"><span>They find you.</span> You see which places bring customers, and not just visitors</h2>
          <div className={cx(page.text, styles.text)}>
            <p>One line for each channel, campaign or link: visitors, leads, signups, new customers and revenue. Add what your ads cost, and you see what came back.</p>
            <p>A customer can find you in several ways before they pay. So you choose which visit gets the credit, and see the same money in {word(Object.keys(MODELS).length)} ways next to each other.</p>
          </div>
          <figure className={styles.wide}>
            <div className={styles.window}><Picture name="sources" narrow={{ "channels-phone": "40rem", channels: "72rem" }} alt="A table in FrondSight with one line for each channel, such as organic search, AI assistants and paid search, and the revenue that each of them brought." /></div>
            <figcaption>This and all other pictures on this page show the app as it is. The data is made up, for an answering service that is sold by subscription.</figcaption>
          </figure>
        </section>

        <section className={cx(styles.station, styles.stop)} aria-labelledby="stop">
          <h2 id="stop"><span>They sign up, or stop on the way.</span> You see where, who, and what they did instead</h2>
          <div className={styles.large}><Picture name="funnel" narrow={{ "funnel-phone": "40rem" }} alt="A funnel in FrondSight with five steps from signup to first use. It gets narrower with each step, and says how many accounts are left and what share stopped." /></div>
          <div className={styles.side}>
            <div className={cx(page.text, styles.text)}>
              <p>Make a funnel from what is already recorded, from a page on your website to a payment. The numbers change while you edit it.</p>
              <p>Each step lists the accounts that stopped there. You also see what those who finished had done early on. It shows what goes together, not what causes it.</p>
            </div>
            <div className={styles.small}><Picture name="instead" alt="A list in FrondSight, called What they did instead: pages and events, each with the share of the accounts that stopped." /></div>
          </div>
        </section>

        <section className={cx(styles.station, styles.paid)} aria-labelledby="paid">
          <h2 id="paid"><span>They pay, upgrade and leave.</span> You see what came, what went, and where it was from</h2>
          <div className={cx(page.text, styles.text)}>
            <p>Recurring revenue, and every change to it: new, back, upgraded, downgraded, lost. Split it by plan, by campaign, or by anything you know about an account. So you see which campaigns bring customers who stay.</p>
          </div>
          <div className={styles.large}><Picture name="changes" narrow={{ "changes-phone": "60rem" }} alt="A chart in FrondSight with a bar for each day: what new, returned and upgraded customers added a month, and below the line what was lost." /></div>
          <div className={styles.small}><Picture name="sums" alt="A table in FrondSight that adds up the month: recurring revenue at the start, new, came back, upgraded, lost, and at the end." /></div>
        </section>

        <section className={cx(styles.station, styles.quiet)} aria-labelledby="quiet">
          <h2 id="quiet"><span>They go quiet.</span> You hear about it while there is still time to help</h2>
          <div className={cx(page.text, styles.text)}>
            <p>{fact.alerts}</p>
            <p>{fact.summary}</p>
          </div>
          <figure className={styles.letter}>
            <blockquote className={ui.card}><p><strong>{alert.subject}</strong> {alert.intro}</p><ul>{alert.lines.map(line => <li key={line}>{line}</li>)}</ul></blockquote>
            <blockquote className={ui.card}><p>{monday.intro}</p><ul>{monday.lines.map(line => <li key={line}>{line}</li>)}</ul></blockquote>
            <figcaption>An alert, and most of the message of one Monday, with the data of the demo.</figcaption>
          </figure>
        </section>
      </div>

      <section className={cx(page.inside, styles.connect)} aria-labelledby="connect">
        <div className={styles.begin}><h2 id="connect">Start with one script tag. Connect the rest when you like</h2><Start /></div>
        <dl>
          <div><dt>Your website</dt><dd>The script is about 3 kB. It counts visits and where they came from. {fact.ties} <a href="/docs/install">Where the script goes</a></dd></div>
          <div><dt>Stripe</dt><dd>Paste a key that can only read. Payments, refunds and subscriptions come in, also the ones from before you came to us. <a href="/docs/payments">How to connect Stripe</a></dd></div>
          <div><dt>Your own Postgres</dt><dd>Pick the tables on a screen: customers, subscriptions, leads, and what people do. We only read, over an encrypted connection. <a href="/docs/database">How the tables are read</a></dd></div>
          <div><dt>Your server</dt><dd>A small JavaScript client, or plain HTTP, for payments that do not go through Stripe, and everything else that happens in your product. <a href="/docs/server">How to send events</a></dd></div>
          <div><dt>Claude</dt><dd>Ask about your numbers in your own words. It sees the same reports as you do, and it can change nothing. <a href="/docs/claude">How to connect Claude</a></dd></div>
        </dl>
      </section>

      <section className={cx(page.inside, styles.kept)} aria-labelledby="kept">
        <h2 id="kept">What it keeps about your visitors, where, and for how long</h2>
        <dl>
          <div><dt>A visit</dt><dd>{fact.visit}</dd></div>
          <div><dt>Coming back</dt><dd>{fact.cookies}</dd></div>
          <div><dt>IP addresses</dt><dd>{fact.address} {fact.mistakes}</dd></div>
          <div><dt>How long</dt><dd>{fact.history}</dd></div>
          {where && <div><dt>Where</dt><dd>{before}{after !== undefined && <><a href="/dpa#annex-4">{AGREEMENT}</a>{after}</>}</dd></div>}
          <div><dt>Leaving</dt><dd>{fact.leave}</dd></div>
        </dl>
      </section>

      <Offer heading="h2" id="cost" title={billingReady() ? "Every plan has everything. You choose by how many events you send" : "There is more in it than this page shows"} lead="Besides what you have seen above, there are events, retention, journeys, a timeline for each account and a live view." more={<a href="/pricing#events">What an event is, and what happens when you send more</a>} />
    </div>
    <StructuredData />
  </PublicFrame>;
}

/** The same for search engines: what this is, who offers it, and what it costs. */
function StructuredData() {
  const who = operator(), url = publicUrl() || undefined;
  const data = {
    "@context": "https://schema.org", "@type": "SoftwareApplication", name: "FrondSight", description: WHAT, url, applicationCategory: "BusinessApplication", operatingSystem: "Web",
    provider: who ? { "@type": "Organization", name: who.name, address: who.address, email: who.email, vatID: who.vat } : undefined,
    offers: billingReady() ? plans.map(plan => ({ "@type": "Offer", name: plan.name, price: plan.month, priceCurrency: "EUR", priceSpecification: { "@type": "UnitPriceSpecification", price: plan.month, priceCurrency: "EUR", unitCode: "MON", valueAddedTaxIncluded: false } })) : undefined,
  };
  // Settings could hold a "<", which would end the element.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replaceAll("<", "\\u003c") }} />;
}
