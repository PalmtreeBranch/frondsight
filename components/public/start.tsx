import { LinkButton } from "@/components/app/link-button";
import { cx, ui } from "@/components/app/ui";
import { plans } from "@/lib/billing/plans.ts";
import { count } from "@/lib/format.ts";
import { facts } from "@/lib/legal/facts.ts";
import { billingReady, signupOpen, supportEmail } from "@/lib/operator.ts";
import styles from "./start.module.css";

/** The way in, and what trying it costs. While something is still missing it says so, because a button that leads to an error is worse. */
export function Start() {
  const { trial, price } = facts(), email = supportEmail();
  if (!signupOpen()) return <p className={styles.note}>You cannot sign up here yet.{email && <> Write to <a href={`mailto:${email}`}>{email}</a>, and you hear when you can.</>}</p>;
  return <div className={styles.start}>
    <LinkButton plain size="md" href="/signup">{trial ? "Start a free trial" : "Create an account"}</LinkButton>
    <p className={styles.note}>{[trial, price].filter(Boolean).join(" ")}</p>
  </div>;
}

/** What is sold. Nothing at all without billing. */
export function Prices() {
  if (!billingReady()) return null;
  return <div className={cx(ui.card, ui.flush)}><table className={styles.prices}>
    <thead><tr><th scope="col">Plan</th><th scope="col">Events a month</th><th scope="col">By the month</th><th scope="col">By the year</th></tr></thead>
    <tbody>{plans.map(plan => <tr key={plan.id}><th scope="row">{plan.name}</th><td>{count(plan.events)}</td><td>€{plan.month}</td><td>€{plan.year}</td></tr>)}</tbody>
  </table></div>;
}
