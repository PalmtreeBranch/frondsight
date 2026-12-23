"use client";
import { useActionState, useState, type ReactNode } from "react";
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

/** A form that leads to another page. It works before the page's own scripts have loaded. After that it is sent by hand, so a mistake empties no field. As a `card` it stands in a page with a frame. */
export function SendForm({ action, submit, card, children }: { action: Action; submit: string; card?: boolean; children: ReactNode }) {
  const [state, run, sent] = useActionState(action, null), { busy, error, act } = useAct(), [tried, setTried] = useState(false);
  const problem = tried ? error : state && !state.ok ? state.error : undefined, button = <Button type="submit" loading={busy || sent}>{submit}</Button>;
  return <form action={run} className={cx(card && ui.card, ui.form)} onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); setTried(true); act(() => action(null, data)); }}>
    {problem && <Alert tone="danger" title={problem} />}
    {children}
    {card ? <div>{button}</div> : button}
  </form>;
}

export const AuthForm = ({ title, lead, action, submit, children, foot }: { title: string; lead: string; action: Action; submit: string; children: ReactNode; foot?: ReactNode }) => <AuthLayout>
  <div><h1>{title}</h1><p className={ui.lead}>{lead}</p></div>
  <SendForm action={action} submit={submit}>{children}</SendForm>
  {foot}
</AuthLayout>;

export const EmailField = () => <Input label="Email" name="email" type="email" autoComplete="username" required />;
export const NewPassword = ({ name = "password", label = "Password" }: { name?: string; label?: string }) => <PasswordField label={label} name={name} description="At least 10 characters." autoComplete="new-password" minLength={10} required />;
export const Password = ({ name = "password", label = "Password" }: { name?: string; label?: string }) => <PasswordField label={label} name={name} autoComplete="current-password" required />;

/** A browser drops the sign-in cookie of an https install when the page itself came over http, and signing in would seem to do nothing. */
export function HttpsNotice({ address }: { address: string }) {
  const hydrated = useHydrated();
  if (!hydrated || !address.startsWith("https://") || location.protocol === "https:" || location.hostname === "localhost") return null;
  return <Alert tone="warning" title="Sign in over https">This page is open without it, so your browser will not keep you signed in. Go to <a className={ui.link} href={address}>{address}</a>.</Alert>;
}
