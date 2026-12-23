"use client";
import { useState } from "react";
import { changeAddress } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { Username } from "@/components/app/auth-form";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { LINK_HOURS } from "@/lib/billing/plans.ts";
import { several } from "@/lib/format.ts";
import styles from "./account.module.css";
import { AboutAddress } from "./help";

/** Asks for another address. Nothing changes before its link was opened, so what comes next stays on the page and does not pass by in a toast. */
export function AddressForm({ email }: { email: string }) {
  const { busy, error, act } = useAct(), [sent, setSent] = useState<string>();
  return <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); const form = event.currentTarget; setSent(undefined); act(() => changeAddress(new FormData(form)), result => { setSent(result.email); form.reset(); }); }}>
    <div className={cx(ui.fields, styles.pair)}><Input label="New address" name="email" type="email" autoComplete="off" required /><Username email={email} /><PasswordField label="Current password" name="current" autoComplete="current-password" required /></div>
    {error && <Alert tone="danger" title={error} />}
    {sent && <Alert tone="success" title={`We have written to ${sent}`}>Your address changes when you open the link there. It works for {several(LINK_HOURS, "hour")}. Until then you sign in as before.</Alert>}
    <div><Button type="submit" variant="secondary" loading={busy}>Change address</Button></div>
    <AboutAddress />
  </form>;
}
