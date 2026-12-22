"use client";
import { useActionState, useState, type ReactNode } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import type { Result } from "@/app/actions/run";
import { AuthLayout } from "./auth-layout";
import { ui } from "./ui";

type Action = (state: Result | null, form: FormData) => Promise<Result>;

export function AuthForm({ title, lead, action, submit, children }: { title: string; lead: string; action: Action; submit: string; children: ReactNode }) {
  const [state, run, busy] = useActionState(action, null);
  return <AuthLayout>
    <div><h1>{title}</h1><p className={ui.lead}>{lead}</p></div>
    <form action={run} className={ui.form}>
      {state && !state.ok && <Alert tone="danger" title={state.error} />}
      {children}
      <Button type="submit" loading={busy}>{submit}</Button>
    </form>
  </AuthLayout>;
}

/** Held in state, because React empties a form after its action and a typo in the password should not cost the address too. */
export function EmailField() {
  const [email, setEmail] = useState("");
  return <Input label="Email" name="email" type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required />;
}
export const NewPassword = ({ name = "password", label = "Password" }: { name?: string; label?: string }) => <PasswordField label={label} name={name} description="At least 10 characters." autoComplete="new-password" minLength={10} required />;
export const Password = ({ name = "password", label = "Password" }: { name?: string; label?: string }) => <PasswordField label={label} name={name} autoComplete="current-password" required />;
