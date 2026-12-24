"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { acceptInvitation } from "@/app/actions/account";
import { declineWithLink, joinWorkspace } from "@/app/actions/auth";
import { useAct } from "@/components/app/act";
import { NewPassword, SendForm, Username } from "@/components/app/auth-form";
import { AuthLayout } from "@/components/app/auth-layout";
import { LinkButton } from "@/components/app/link-button";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import type { JoinPage } from "@/lib/accounts/invitations.ts";
import { intoWhat, youDo } from "@/lib/accounts/words.ts";
import { signInPath } from "@/lib/auth/rules.ts";
import styles from "./account.module.css";
import { DeclineButton } from "./decline";
import { WithGoogle } from "./google";
import { Help } from "./help";
import { SignOutButton } from "./sign-out";
import type { Invited } from "./words.ts";

const MARK = "\u0000";
/** The sentence of the mail, with the names standing out. */
const Into = ({ sites, workspace }: Pick<Invited, "sites" | "workspace">) => intoWhat(sites, workspace, name => `${MARK}${name}${MARK}`).split(MARK).map((part, i) => (i % 2 ? <strong key={i} className={styles.who}>{part}</strong> : part));

/** An invitation behind its link, and what whoever opened it has to do to accept it. Declining needs no more than the link. */
export function Join({ token, email, workspace, role, sites, by, until, step, me, google }: { token: string; email: string; step: JoinPage["step"]; /** Whoever is signed in. */ me?: string; /** This service lets people in with Google. */ google?: boolean } & Omit<Invited, "id">) {
  const { busy, error, setError, act } = useAct(), router = useRouter(), [declined, setDeclined] = useState(false), heading = useRef<HTMLHeadingElement>(null), here = `/join?token=${token}`;
  useEffect(() => { if (declined) heading.current?.focus(); }, [declined]);
  if (declined) return <AuthLayout>
    <div><h1 ref={heading} tabIndex={-1} className={styles.told}>Invitation declined</h1><p className={ui.lead}>It is deleted, together with your address in it, and nobody is told. You can close this page.</p></div>
    {me && <div className={ui.row}><LinkButton plain href="/" size="md">Open FrondSight</LinkButton></div>}
  </AuthLayout>;

  // The page says where to go instead when the invitation is gone by now.
  const accept = () => act(() => acceptInvitation({ token }), ({ to }) => router.push(to), problem => { setError(problem); router.refresh(); });
  const who = <strong className={styles.who}>{email}</strong>;
  return <AuthLayout>
    <div><h1>You are invited</h1><p className={ui.lead}><strong className={styles.who}>{by}</strong> invites you to <Into sites={sites} workspace={workspace} />. {youDo(role, sites)}</p></div>
    <div className={ui.form}>
      {step === "password" && <><p>{google ? <>You are in with the Google account of {who}, or with a password.</> : <>Choose a password for {who}, and you are in.</>}</p>{google && <WithGoogle next={here} />}<SendForm action={joinWorkspace} submit="Join" again><input type="hidden" name="token" value={token} /><Username email={email} /><NewPassword /></SendForm></>}
      {step === "sign-in" && <><p>There is an account for {who} already. Sign in with it, and you come back here.</p><LinkButton href={signInPath(here)} size="md">Sign in</LinkButton></>}
      {step === "sign-out" && <><p>The invitation is for {who}, and you are signed in as <strong className={styles.who}>{me}</strong>. Sign out in this browser, and you come back here.</p><SignOutButton next={here}>Sign out</SignOutButton></>}
      {step === "accept" && <><p>You join with your account, {who}.</p>{error && <Alert tone="danger" title={error} />}<Button loading={busy} onClick={accept}>Join</Button></>}
    </div>
    <div className={ui.stack}>
      <p className={ui.hint}>The invitation works until {until}. When you decline it, your address is deleted at once.</p>
      <div><DeclineButton alone workspace={workspace} action={async () => { const result = await declineWithLink({ token }); if (result.ok) setDeclined(true); return result; }} /></div>
      <Help />
    </div>
  </AuthLayout>;
}
