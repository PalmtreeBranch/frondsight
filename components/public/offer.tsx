import type { ReactNode } from "react";
import { LinkButton } from "@/components/app/link-button";
import { cx, ui } from "@/components/app/ui";
import Button from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { inDollars, UNTRIED } from "@/lib/billing/dollars.ts";
import { LARGER, plans } from "@/lib/billing/plans.ts";
import { count } from "@/lib/format.ts";
import { hasCustomers } from "@/lib/launch/own.ts";
import { facts } from "@/lib/legal/facts.ts";
import { billingReady, signupOpen, supportEmail } from "@/lib/operator.ts";
import { REPOSITORY } from "@/lib/repository.ts";
import styles from "./offer.module.css";
import page from "./page.module.css";
import { signedIn } from "./signed-in.ts";

/** What it costs, the way in, and the way without us. */
export function Offer({ heading: Heading, id, title, lead, more, field }: { heading: "h1" | "h2"; id: string; title: string; lead?: string; more?: ReactNode; field?: boolean }) {
  const fact = facts(), Own = Heading === "h1" ? "h2" : "h3";
  return <section className={page.field} aria-labelledby={id}><div className={cx(page.inside, styles.offer)}>
    <Heading id={id}>{title}</Heading>
    {lead && <p className={styles.lead}>{lead}</p>}
    <Prices />
    <div className={styles.terms}><Start beside={billingReady() || Heading === "h1"} field={field} />{billingReady() && <p>{fact.vat} {fact.yearly} {more}</p>}</div>
    <div className={styles.own}><Own>Or run it yourself</Own><p>{fact.selfhost} <a href={REPOSITORY}>Get the source code</a></p></div>
  </div></section>;
}

/**
 * The way in, and what trying it costs. While something is still missing it says so, because a button that leads to an error is worse.
 * `beside` the prices, or below a heading that says there are none, it does not name them again. With `field` it asks for the website
 * right there, and nobody has to type it a second time. That is a plain form, so it works without JavaScript, and with nothing in it.
 */
export async function Start({ beside, field }: { beside?: boolean; field?: boolean }) {
  const { trial, price } = facts(), email = supportEmail(), note = [trial, beside ? "" : price].filter(Boolean).join(" ");
  if (await signedIn()) return <div className={styles.start}><LinkButton plain size="md" href="/">Open FrondSight</LinkButton></div>;
  if (!signupOpen()) return <p className={styles.note}>{(await hasCustomers()) ? "Nobody new can sign up here at the moment." : "You cannot sign up here yet."}{email && <> Write to <a href={`mailto:${email}`}>{email}</a>, and you hear when you can.</>}</p>;
  const go = trial ? "Start a free trial" : "Create an account";
  return <div className={styles.start}>
    {field ? <form action="/signup" className={styles.site}>
      <Input label="Your website" name="site" placeholder="example.com" inputMode="url" autoComplete="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={253} />
      <Button type="submit">{go}</Button>
    </form> : <LinkButton plain size="md" href="/signup">{go}</LinkButton>}
    {note && <p className={styles.note}>{note}</p>}
  </div>;
}

/** What is sold, and what it will cost to grow beyond that. For the sizes that nobody can buy yet there has to be somebody to write to. Nothing at all without billing. */
async function Prices() {
  if (!billingReady()) return null;
  const email = supportEmail(), larger = email ? LARGER : [], below = [larger.length && UNTRIED, await inDollars()].filter(Boolean).join(" ");
  return <div className={styles.table}>
    <Figures label="Plans and prices" className={styles.prices}>
      <thead><tr><th scope="col">Events a month</th><th scope="col">By the month</th><th scope="col">By the year</th></tr></thead>
      <tbody>{[...plans, ...larger].map(plan => <tr key={plan.id}><th scope="row">{larger.includes(plan) ? <><span>{count(plan.events)}</span> <a href={`mailto:${email}`}>Write to us</a></> : count(plan.events)}</th><td>€{plan.month}</td><td>€{plan.year}</td></tr>)}</tbody>
    </Figures>
    {below && <p>{below}</p>}
  </div>;
}

/** A small table. With large letters on a small screen it scrolls in its card, like every table of the app, and by keyboard too. */
export const Figures = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => <div className={cx(ui.card, ui.flush, ui.tableScroll)} tabIndex={0} role="region" aria-label={label}><table className={cx(page.figures, className)}>{children}</table></div>;
