import type { ReactNode } from "react";
import { LinkButton } from "@/components/app/link-button";
import { cx, ui } from "@/components/app/ui";
import { FREE_EVENTS, plans } from "@/lib/billing/plans.ts";
import { count } from "@/lib/format.ts";
import { facts } from "@/lib/legal/facts.ts";
import { billingReady, signupOpen, supportEmail } from "@/lib/operator.ts";
import styles from "./offer.module.css";
import page from "./page.module.css";
import { signedIn } from "./signed-in.ts";

export const REPOSITORY = "https://github.com/PalmtreeBranch/frondsight";

/** What it costs, the way in, and the way without us. */
export function Offer({ heading: Heading, id, title, lead, more }: { heading: "h1" | "h2"; id: string; title: string; lead?: string; more?: ReactNode }) {
  const fact = facts(), Own = Heading === "h1" ? "h2" : "h3";
  return <section className={page.field} aria-labelledby={id}><div className={cx(page.inside, styles.offer)}>
    <Heading id={id}>{title}</Heading>
    {lead && <p className={styles.lead}>{lead}</p>}
    <Prices />
    <div className={styles.terms}><Start beside={billingReady() || Heading === "h1"} />{billingReady() && <p>{fact.vat} {fact.yearly} {more}</p>}</div>
    <div className={styles.own}><Own>Or run it yourself</Own><p>{fact.selfhost} <a href={REPOSITORY}>Get the source code</a></p></div>
  </div></section>;
}

/** The way in, and what trying it costs. While something is still missing it says so, because a button that leads to an error is worse. `beside` the prices, or below a heading that says there are none, it does not name them again. */
export async function Start({ beside }: { beside?: boolean }) {
  const { freePlan, price } = facts(), email = supportEmail(), note = [freePlan, beside ? "" : price].filter(Boolean).join(" ");
  if (await signedIn()) return <div className={styles.start}><LinkButton plain size="md" href="/">Open FrondSight</LinkButton></div>;
  if (!signupOpen()) return <p className={styles.note}>You cannot sign up here yet.{email && <> Write to <a href={`mailto:${email}`}>{email}</a>, and you hear when you can.</>}</p>;
  return <div className={styles.start}>
    <LinkButton plain size="md" href="/signup">{freePlan ? "Start for free" : "Create an account"}</LinkButton>
    {note && <p className={styles.note}>{note}</p>}
  </div>;
}

/** What is sold, including the permanent Free tier for small projects. Nothing at all without billing. */
function Prices() {
  if (!billingReady()) return null;
  return <Figures label="Plans and prices" className={styles.prices}>
    <thead><tr><th scope="col">Plan</th><th scope="col">Events a month</th><th scope="col">By the month</th><th scope="col">By the year</th></tr></thead>
    <tbody>
      <tr><th scope="row">Free</th><td>{count(FREE_EVENTS)}</td><td>€0</td><td>€0</td></tr>
      {plans.map(plan => <tr key={plan.id}><th scope="row">{plan.name}</th><td>{count(plan.events)}</td><td>€{plan.month}</td><td>€{plan.year}</td></tr>)}
    </tbody>
  </Figures>;
}

/** A small table. With large letters on a small screen it scrolls in its card, like every table of the app, and by keyboard too. */
export const Figures = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => <div className={cx(ui.card, ui.flush, ui.tableScroll)} tabIndex={0} role="region" aria-label={label}><table className={cx(page.figures, className)}>{children}</table></div>;
