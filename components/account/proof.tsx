"use client";
import { useState } from "react";
import { askForCode } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { Username } from "@/components/app/auth-form";
import { Digits } from "@/components/app/digits";
import { useMe } from "@/components/app/me";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { PasswordField } from "@/components/arc/password-field/password-field";
import type { Step } from "@/lib/auth/proof.ts";
import { CODE_MINUTES } from "@/lib/billing/plans.ts";
import styles from "./account.module.css";

/**
 * For a step that a stranger at somebody's desk must not take: their password, or six digits by mail when they have none. The
 * form sends it as `current`, and the server knows which of the two it has to be.
 */
export function Proof({ step }: { step: Step }) {
  const { email, password } = useMe(), { busy, error, act } = useAct(), [sent, setSent] = useState<string>();
  if (password) return <><Username email={email} /><PasswordField label="Current password" name="current" autoComplete="current-password" required /></>;
  return <div className={ui.form}>
    <p role="status">{sent ? <>Six digits are on their way to <strong className={styles.who}>{sent}</strong>. They work for {CODE_MINUTES} minutes, once, and only for this.</> : "You have no password, so six digits by mail show that it is you."}</p>
    {error && <Alert tone="danger" title={error} />}
    <div><Button type="button" variant="secondary" data-first loading={busy} onClick={() => act(() => askForCode(step), result => setSent(result.email))}>{sent ? "Email me new ones" : "Email me six digits"}</Button></div>
    <Digits name="current" />
  </div>;
}
