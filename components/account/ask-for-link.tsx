"use client";
import { useActionState, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { askForReset, askForSignup } from "@/app/actions/auth";
import { useAct } from "@/components/app/act";
import { AuthLayout } from "@/components/app/auth-layout";
import { InboxLink } from "@/components/app/inbox-links";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { several } from "@/lib/format.ts";
import { LINK_HOURS, RESET_HOURS } from "@/lib/billing/plans.ts";
import styles from "./account.module.css";
import { WithGoogle } from "./google";
import { AboutAddress, Help } from "./help";

const KINDS = {
  signup: { ask: askForSignup, submit: "Sign up", fill: "email", hours: LINK_HOURS, again: "Another mail is on its way", sent: (who: ReactNode) => <>We have written to {who}. Open the link in that mail to go on.</> },
  reset: { ask: askForReset, submit: "Send me a link", fill: "username", hours: RESET_HOURS, again: "If there is an account, another mail is on its way", sent: (who: ReactNode) => <>If {who} has an account, a link is on its way. If nothing comes, your account has another address.</> },
};

/**
 * Asks for an address and has a link sent there. What it says after that is the same for every address, so nobody finds out
 * who has an account. Like every form that leads on, it works before the page's own scripts have loaded.
 */
export function AskForLink({ kind, title, lead, known = "", site, wrong, google, foot }: { kind: keyof typeof KINDS; title: string; lead: ReactNode; /** An address to begin with. */ known?: string; /** The website that they have written down already. */ site?: string; /** What is wrong with it, when it is none. */ wrong?: string; /** The way with Google, where there is one. */ google?: ComponentProps<typeof WithGoogle>; foot: ReactNode }) {
  const { ask, submit, fill, hours, again, sent } = KINDS[kind], [state, run, sending] = useActionState(ask, null), { busy, error, setError, act } = useAct(), toast = useToast();
  const [to, setTo] = useState(state?.ok ? state.email : ""), [last, setLast] = useState(known), [website, setWebsite] = useState(site), [tried, setTried] = useState(false), heading = useRef<HTMLHeadingElement>(null);
  const problem = tried ? error : state && !state.ok ? state.error : undefined;
  const send = (form: FormData, then: (email: string) => void) => { setTried(true); act(() => ask(null, form), ({ email }) => then(email)); };
  useEffect(() => { if (to && tried) heading.current?.focus(); }, [to, tried]);

  if (to) return <AuthLayout>
    <div><h1 ref={heading} tabIndex={-1} className={styles.told}>Check your email</h1><p className={ui.lead}>{sent(<strong className={styles.who}>{to}</strong>)}</p></div>
    <p className={ui.hint}>It can take a minute, and it can end up in your spam folder. The link works for {several(hours, "hour")}.</p>
    {problem && <Alert tone="danger" title={problem} />}
    <div className={ui.row}>
      <InboxLink email={to} />
      <Button variant="secondary" loading={busy} onClick={() => { const form = new FormData(); form.set("email", to); if (website) form.set("site", website); send(form, () => toast(again)); }}>Send it again</Button>
      <Button variant="ghost" disabled={busy} onClick={() => { setTried(true); setError(undefined); setLast(to); setTo(""); }}>Use another address</Button>
    </div>
    <Help />
  </AuthLayout>;
  return <AuthLayout>
    <div><h1>{title}</h1><p className={ui.lead}>{lead}</p></div>
    <form action={run} className={ui.form} onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); if (wrong) setWebsite(String(form.get("site"))); send(form, setTo); }}>
      {google && <WithGoogle {...google} />}
      {problem && <Alert tone="danger" title={problem} />}
      {wrong ? <Input label="Your website" name="site" defaultValue={website} error={problem ? undefined : wrong} placeholder="example.com" inputMode="url" autoCapitalize="none" spellCheck={false} /> : site && <input type="hidden" name="site" value={site} />}
      {/* Whoever comes back for another address goes on where they were. */}
      <Input label="Email" name="email" type="email" autoComplete={fill} defaultValue={last} autoFocus={tried} required />
      {/* Nobody sees this one. What fills it in is a script, and gets no mail. */}
      {kind === "signup" && <div className={ui.unseen} aria-hidden="true"><label>Topic <input name="topic" tabIndex={-1} autoComplete="off" /></label></div>}
      <Button type="submit" loading={busy || sending}>{submit}</Button>
    </form>
    <div className={ui.stack}>{foot}<AboutAddress /><Help /></div>
  </AuthLayout>;
}
