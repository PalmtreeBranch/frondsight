import { CopyButton } from "@/components/arc/copy-button/copy-button";
import type { Payer } from "@/lib/payments/payer.ts";
import styles from "./payer.module.css";
import { cx, ui } from "./ui";

export const PAYER = { customer: "Customer", order: "Order", payment: "Payment" } as const;
/** The way to whoever paid: their page where the money was taken, in a new tab, or the number to look for over there. `beside`: the name of the provider stands next to it already. */
export const PayerLink = ({ payer: { provider, what, id, page }, beside }: { payer: Payer; beside?: boolean }) => page
  ? <a className={ui.link} href={page} target="_blank" rel="noreferrer" aria-label={`Open in ${provider}: ${what} ${id}`}>Open in {provider}</a>
  : <span className={styles.number}><span>{beside ? `${PAYER[what]} ` : `${provider} `}<span className={cx(ui.code, styles.short)} title={id}>{id}</span></span><CopyButton value={id} label={`Copy the number of the ${what}`} iconOnly variant="plain" /></span>;
