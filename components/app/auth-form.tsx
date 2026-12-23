"use client";
import { useRouter } from "next/navigation";
import { useActionState, useRef, useState, type ReactNode } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import type { Result } from "@/app/actions/run";
import { useAct } from "./act";
import { AuthLayout } from "./auth-layout";
import { useHydrated } from "./use-hydrated";
import { cx, ui } from "./ui";

type Action = (state: Result | null, form: FormData) => Promise<Result>;

/**
 * A form that leads to another page. It works before the page's own scripts have loaded. After that it is sent by hand, so a
 * mistake empties no field. As a `card` it stands in a page with a frame. With `again` the page is asked for once more after
 * a no: the link it stands behind can have been used up in the meantime, and then the page says where to go instead.
 */
export function SendForm({ action, submit, card, again, children }: { action: Action; submit: string; card?: boolean; again?: boolean; children: ReactNode }) {
  const [state, run, sent] = useActionState(action, null), { busy, error, setError, act } = useAct(), [tried, setTried] = useState(false), router = useRouter(), top = useRef<HTMLDivElement>(null);
  const problem = tried ? error : state && !state.ok ? state.error : undefined, button = <Button type="submit" loading={busy || sent}>{submit}</Button>;
  // The button can be a screen away from the reason why nothing happened.
  const failed = (text: string) => { setError(text); requestAnimationFrame(() => top.current?.scrollIntoView({ block: "nearest" })); if (again) router.refresh(); };
  return <form action={run} className={cx(card && ui.card, ui.form)} onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); setTried(true); act(() => action(null, data), undefined, failed); }}>
    {problem && <div ref={top}><Alert tone="danger" title={problem} /></div>}
    {children}
    {card ? <div>{button}</div> : button}
  </form>;
}

export const AuthForm = ({ title, lead, action, submit, again, children, foot }: { title: string; lead: ReactNode; action: Action; submit: string; again?: boolean; children: ReactNode; foot?: ReactNode }) => <AuthLayout>
  <div><h1>{title}</h1><p className={ui.lead}>{lead}</p></div>
  <SendForm action={action} submit={submit} again={again}>{children}</SendForm>
  {foot}
</AuthLayout>;

export const EmailField = () => <Input label="Email" name="email" type="email" autoComplete="username" required />;
export const NewPassword = ({ name = "password", label = "Password" }: { name?: string; label?: string }) => <PasswordField label={label} name={name} description="At least 10 characters." autoComplete="new-password" minLength={10} required />;
export const Password = ({ name = "password", label = "Password" }: { name?: string; label?: string }) => <PasswordField label={label} name={name} autoComplete="current-password" required />;

/** Whose password a form is about, for password managers and for nobody else. Without it they would keep a new password under no name, or under a wrong one. */
export const Username = ({ email }: { email: string }) => <input className={ui.unseen} type="email" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" />;

/** A browser drops the sign-in cookie of an https install when the page itself came over http, and signing in would seem to do nothing. */
export function HttpsNotice({ address }: { address: string }) {
  const hydrated = useHydrated();
  if (!hydrated || !address.startsWith("https://") || location.protocol === "https:" || location.hostname === "localhost") return null;
  return <Alert tone="warning" title="Sign in over https">This page is open without it, so your browser will not keep you signed in. Go to <a className={ui.link} href={address}>{address}</a>.</Alert>;
}
