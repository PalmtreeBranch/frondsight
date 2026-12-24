"use client";
import { useRouter } from "next/navigation";
import { useActionState, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import type { Result } from "@/app/actions/run";
import { useAct } from "./act";
import styles from "./auth-form.module.css";
import { AuthLayout } from "./auth-layout";
import { useHydrated } from "./use-hydrated";
import { cx, ui } from "./ui";

type Action = (state: Result | null, form: FormData) => Promise<Result>;
/** Another button of the same form, for whoever goes on without the rest of it. It sends `name` and `value` along, and nothing but the address has to be there. */
export interface Other { name: string; value: string; label: string; /** Somebody came in with it last time. */ last?: boolean }

/** Around the button of the way that somebody came in last, in this browser. */
export const Lately = ({ on, children }: { on?: boolean; children: (about?: string) => ReactNode }) => { const id = useId(); return on ? <span className={styles.lately}>{children(id)}<Badge size="sm" id={id}>Last used</Badge></span> : children(); };

/**
 * A form that leads to another page. It works before the page's own scripts have loaded. After that it is sent by hand, so a
 * mistake empties no field. As a `card` it stands in a page with a frame. With `again` the page is asked for once more after
 * a no: the link it stands behind can have been used up in the meantime, and then the page says where to go instead.
 */
export function SendForm({ action, submit, last, other, card, again, children }: { action: Action; submit: string; /** The same for the first button. */ last?: boolean; other?: Other; card?: boolean; again?: boolean; children?: ReactNode }) {
  const [state, run, sent] = useActionState(action, null), { busy, error, setError, act } = useAct(), [pressed, setPressed] = useState<"first" | "other">(), router = useRouter(), top = useRef<HTMLDivElement>(null);
  const problem = pressed ? error : state && !state.ok ? state.error : undefined;
  // The button can be a screen away from the reason why nothing happened.
  const failed = (text: string) => { setError(text); requestAnimationFrame(() => top.current?.scrollIntoView({ block: "nearest" })); if (again) router.refresh(); };
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget, button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null, data = new FormData(form), second = !!other && button?.name === other.name;
    if (second) {
      // The browser looks at nothing when this one is pressed, or it would ask for the password too.
      const email = form.querySelector<HTMLInputElement>("input[type=email]:not([readonly])");
      if (email && !email.reportValidity()) return;
      data.set(other.name, other.value);
    }
    setPressed(second ? "other" : "first"); act(() => action(null, data), undefined, failed);
  };
  const first = <Lately on={last}>{about => <Button type="submit" loading={sent || (busy && pressed === "first")} disabled={busy && pressed === "other"} aria-describedby={about}>{submit}</Button>}</Lately>;
  return <form action={run} className={cx(card && ui.card, ui.form)} onSubmit={send}>
    {problem && <div ref={top}><Alert tone="danger" title={problem} /></div>}
    {children}
    {card ? <div>{first}</div> : first}
    {other && <Lately on={other.last}>{about => <Button type="submit" variant="secondary" name={other.name} value={other.value} formNoValidate loading={busy && pressed === "other"} disabled={sent || (busy && pressed === "first")} aria-describedby={about}>{other.label}</Button>}</Lately>}
  </form>;
}

/** `before` stands above the form, for a way in that needs none of its fields. */
export const AuthForm = ({ title, lead, before, foot, ...form }: { title: string; lead?: ReactNode; before?: ReactNode; foot?: ReactNode; action: Action; submit: string; last?: boolean; other?: Other; again?: boolean; children?: ReactNode }) => <AuthLayout>
  <div><h1>{title}</h1>{lead && <p className={ui.lead}>{lead}</p>}</div>
  {before ? <div className={ui.form}>{before}<SendForm {...form} /></div> : <SendForm {...form} />}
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
