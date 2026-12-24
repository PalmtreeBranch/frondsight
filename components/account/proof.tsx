"use client";
import { useEffect, useRef, useState } from "react";
import { askForCode } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { Username } from "@/components/app/auth-form";
import { Digits } from "@/components/app/digits";
import { useMe } from "@/components/app/me";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { PasswordField } from "@/components/arc/password-field/password-field";
import type { Step } from "@/lib/auth/proof.ts";
import { CODE_MINUTES } from "@/lib/billing/plans.ts";
import styles from "./account.module.css";

/**
 * For a step that a stranger at somebody's desk must not take: their password, or six digits by mail when they have none or do
 * not know it any more. The form sends either as `current`. With `reach` it takes the digits, because it matters that a mail arrives.
 */
export function Proof({ step, reach }: { step: Step; reach?: boolean }) {
  const { email, password, mail } = useMe(), { busy, error, act } = useAct(), [sent, setSent] = useState<{ to: string }>(), digits = useRef<HTMLInputElement>(null);
  const send = () => act(() => askForCode(step), result => setSent({ to: result.email })), problem = error && <Alert tone="danger" title={error} />;
  // They come next, and on a phone the keyboard offers them out of the mail.
  useEffect(() => { if (sent) digits.current?.focus(); }, [sent]);
  if (password && !reach && !sent) return <div className={styles.proof}>
    <Username email={email} /><PasswordField label="Current password" name="current" autoComplete="current-password" required />
    {problem}
    {mail && <div><Button type="button" variant="ghost" size="sm" className={styles.instead} loading={busy} onClick={send}>Email me six digits instead</Button></div>}
  </div>;
  return <div className={cx(ui.form, styles.proof)}>
    <p role="status">{sent ? <>Six digits are on their way to <strong className={styles.who}>{sent.to}</strong>. They work for {CODE_MINUTES} minutes, once, and only for this.</> : reach ? <>Six digits show first that a mail reaches you at <strong className={styles.who}>{email}</strong>.</> : "You have no password, so six digits by mail show that it is you."}</p>
    {problem}
    <div><Button type="button" variant="secondary" data-first loading={busy} onClick={send}>{sent ? "Email me new ones" : "Email me six digits"}</Button></div>
    <Digits name="current" ref={digits} />
  </div>;
}
