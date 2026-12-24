"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { declineWithLink, welcome } from "@/app/actions/auth";
import { AuthForm, NewPassword, Username } from "@/components/app/auth-form";
import { cx, ui } from "@/components/app/ui";
import type { Begins } from "@/lib/accounts/signup.ts";
import styles from "./account.module.css";
import { CompanyFields } from "./company-fields";
import { DeclineButton } from "./decline";
import { Help } from "./help";
import { OtherAccount } from "./sign-out";
import { forWhat, type Invited } from "./words.ts";

/** The end of signing up: a password, unless Google signs them in, and then either a company or a workspace that somebody asked them into. */
export function Welcome({ token, email, me, begins, invitations, countries, google, site }: { token: string; email: string; /** Whoever is signed in already. */ me?: string; begins: Begins; invitations: Invited[]; countries: string[]; /** They come with a Google account, which signs them in from then on. */ google?: boolean; /** The website that they wrote down first. */ site?: string }) {
  const router = useRouter(), [chosen, choose] = useState(invitations[0]?.id), invited = invitations.find(invitation => invitation.id === chosen);
  const way = (id: string, on: boolean, title: string, text: string) => <label><input type="radio" name="invitation" value={id} checked={on} onChange={() => choose(id)} /><span><strong className={styles.who}>{title}</strong><span className={cx(ui.hint, ui.small)}>{text}</span></span></label>;
  const decline = async (id: string) => { const result = await declineWithLink({ id, signup: token }); if (result.ok) router.refresh(); return result; };
  return <AuthForm title="Set up your account" lead={<>It is for <strong className={styles.who}>{email}</strong>.{google && " Google signs you in, so there is no password to choose."}{site && !invited && <> Then you add <strong className={styles.who}>{site}</strong>.</>}</>} action={welcome} submit={invited ? "Join" : "Create account"} again foot={<Help />}>
    {me && <OtherAccount email={me} />}
    <input type="hidden" name="token" value={token} />
    {invitations.length > 0 && <fieldset className={styles.ways}><legend>How do you want to begin?</legend><div className={ui.group}>
      {invitations.map(({ id, workspace, ...asked }) => <div key={id} className={styles.way}>{way(id, id === invited?.id, `Join ${workspace}`, forWhat(asked))}<DeclineButton workspace={workspace} action={() => decline(id)} /></div>)}
      <div className={styles.way}>{way("", !invited, "With a workspace of your own", "For your company, with you as its owner")}</div>
    </div></fieldset>}
    {!google && <><Username email={email} /><NewPassword /></>}
    {!invited && <CompanyFields countries={countries} begins={begins} />}
  </AuthForm>;
}
