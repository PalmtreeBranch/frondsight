"use client";
import type { ReactNode } from "react";
import styles from "./auth-layout.module.css";
import { Mark } from "./mark";
import { useService } from "./providers";
import { cx, ui } from "./ui";

/**
 * A page for somebody who is not inside. On a service it names who runs it, and leads to the public pages. Those are plain
 * links that keep to themselves where somebody came from, because the address of such a page can hold the token of a link.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  const { hosted, operator } = useService(), name = <><Mark field size={24} />FrondSight</>, main = <main className={cx(ui.authMain, hosted && ui.main)} tabIndex={hosted ? -1 : undefined}><div className={ui.authBox}>{children}</div></main>;
  return <div className={ui.auth}>
    <header className={ui.field}>{hosted ? <a href="/" rel="noreferrer" className={cx(ui.brand, styles.home)}>{name}</a> : <span className={ui.brand}>{name}</span>}<Mark field size={320} /><p className={ui.fieldText}>See what makes your product grow</p></header>
    {hosted ? <div className={styles.side}>{main}<footer className={styles.foot}>
      {operator && <span>FrondSight is run by {operator}</span>}
      <a href="/terms" rel="noreferrer">Terms</a><a href="/privacy" rel="noreferrer">Privacy</a><a href="/dpa" rel="noreferrer">Data processing</a>
    </footer></div> : main}
  </div>;
}
