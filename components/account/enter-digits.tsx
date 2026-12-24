"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { askAgain, signInWithCode } from "@/app/actions/auth";
import { useAct } from "@/components/app/act";
import { SendForm } from "@/components/app/auth-form";
import { AuthLayout } from "@/components/app/auth-layout";
import { Digits } from "@/components/app/digits";
import { InboxLink } from "@/components/app/inbox-links";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { useHydrated } from "@/components/app/use-hydrated";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CODE_MINUTES } from "@/lib/billing/plans.ts";
import { several } from "@/lib/format.ts";
import styles from "./account.module.css";
import { Help } from "./help";

/** So long after one mail nobody can ask for the next, because it may still be on its way. */
const WAIT = 60_000;

/** The digits out of the mail that this browser asked for. What it says is the same for an address without an account, so nobody finds out who has one. */
export function EnterDigits({ email, asked, unproven }: { email: string; /** When they asked, in milliseconds. */ asked: number; /** They come from Google, which does not vouch for the address. */ unproven?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null), who = <strong className={styles.who}>{email}</strong>;
  // Where a keyboard is at hand, the cursor waits for the digits. On a phone it would cover the way to the mailbox, which comes first there.
  useEffect(() => { (matchMedia("(pointer: fine)").matches ? document.querySelector<HTMLInputElement>("input[name=digits]") : heading.current)?.focus({ preventScroll: true }); }, []);
  return <AuthLayout>
    <div><h1 ref={heading} tabIndex={-1} className={styles.told}>Check your email</h1><p className={ui.lead}>{unproven
      ? <>Google does not vouch for {who}, so we have written there, if you can sign in or sign up with it. Open the link in that mail. If it holds six digits, you can write them here instead.</>
      : <>If {who} has an account here, a mail with a link and six digits is on its way. Both work for {CODE_MINUTES} minutes.</>}</p></div>
    <SendForm action={signInWithCode} submit="Sign in" again><Digits /></SendForm>
    <div className={ui.stack}>
      <div className={ui.row}><InboxLink email={email} /><SendAgain key={asked} asked={asked} /></div>
      <p className={ui.hint}>Nothing there after two minutes? Look among spam, or <Link className={ui.link} href="/login">use another address</Link>.</p>
      <Help />
    </div>
  </AuthLayout>;
}

function SendAgain({ asked }: { asked: number }) {
  const { busy, error, act } = useAct(), toast = useToast(), hydrated = useHydrated(), [now, setNow] = useState(asked);
  useEffect(() => { const look = () => setNow(Date.now()); look(); const timer = setInterval(look, 1_000); return () => clearInterval(timer); }, []);
  // The clock of whoever reads this can be wrong, and nobody waits longer for that.
  const left = Math.min(Math.ceil((asked + WAIT - now) / 1_000), WAIT / 1_000);
  if (!hydrated) return null;
  if (left > 0) return <p className={ui.hint}>You can have it sent again in {several(left, "second")}.</p>;
  return <>
    <Button variant="secondary" loading={busy} onClick={() => act(askAgain, () => toast("Another mail is on its way", "The one before no longer works."))}>Send it again</Button>
    {error && <Alert tone="danger" title={error} />}
  </>;
}
