"use client";
import { useState, type ReactNode } from "react";
import { changePassword, dropGoogle, dropPassword, signOutEverywhere, startGoogle } from "@/app/actions/account";
import type { Result } from "@/app/actions/run";
import { NewPassword } from "@/components/app/auth-form";
import { ConfirmButton } from "@/components/app/confirm";
import { FormDialog } from "@/components/app/form-dialog";
import { useMe } from "@/components/app/me";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Button } from "@/components/arc/button/button";
import { DialogTrigger } from "@/components/arc/dialog/dialog";
import type { Step } from "@/lib/auth/proof.ts";
import { Proof } from "./proof";

const Row = ({ name, text, children }: { name: string; text: string; children?: ReactNode }) => <div className={ui.item}><div className={ui.itemText}><strong>{name}</strong><span className={ui.hint}>{text}</span></div>{children && <div className={ui.itemActions}>{children}</div>}</div>;

interface Way<T extends object> { /** What the button says, and what it is called where nobody sees the row around it. */ label: string; about: string; title: string; text: string; submit: string; danger?: boolean; step: Step; /** Only the digits of a mail count. */ reach?: boolean; action: (form: FormData) => Promise<Result<T>>; /** Said in a toast once it is done. */ done?: string; then?: (result: T) => void; children?: ReactNode }
/** A button that asks who they are before it changes how somebody gets in. */
function WayButton<T extends object>({ label, about, step, reach, done, action, children, ...dialog }: Way<T>) {
  const [open, setOpen] = useState(false), toast = useToast();
  return <FormDialog {...dialog} open={open} onOpenChange={setOpen} leaves={label !== "Change"} action={async form => { const result = await action(form); if (result.ok && done) toast(done); return result; }}
    trigger={<DialogTrigger asChild><Button variant="secondary" size="sm" aria-label={about}>{label}</Button></DialogTrigger>}>
    <Proof step={step} reach={reach} />{children}
  </FormDialog>;
}

const OUT = "Your other devices are signed out, and the apps you connected have to connect again.";
/**
 * The ways in that somebody has. Each can be taken away, unless `stay` says why it has to stay. What this install cannot do is
 * left out: without Google and without mail there is a password, and nothing to choose.
 */
export function SignInWays({ google, offers, byMail, reach, stay }: { /** The day since which a Google account opens this one. */ google?: string; /** This install lets people in with Google. */ offers: boolean; /** And with a link by mail. */ byMail: boolean; /** Without a password only that would be left, and nobody knows yet whether a mail arrives. */ reach?: boolean; stay: { password?: string; google?: string } }) {
  const { email, password } = useMe(), instead = [google && offers && "Google", byMail && "a link by mail"].filter(Boolean).join(" or ");
  const said = (text: string, why?: string) => [text, why].filter(Boolean).join(" ");
  return <div className={ui.group}>
    {password ? <Row name="Password" text={said("You have one.", stay.password)}>
      <WayButton label="Change" about="Change your password" title="Change your password" text={OUT} submit="Change password" step="password" action={changePassword} done="Password changed"><NewPassword name="next" label="New password" /></WayButton>
      {!stay.password && <WayButton label="Take away" about="Take your password away" title="Take your password away?" text={`From then on you sign in with ${instead}. ${OUT}`} submit="Take it away" danger step="password" reach={reach} action={dropPassword} done="Password taken away" />}
    </Row> : <Row name="Password" text="You have none.">
      <WayButton label="Set one" about="Set a password" title="Set a password" text={`From then on you can also sign in with it. ${OUT}`} submit="Set password" step="password" action={changePassword} done="Password set"><NewPassword name="next" label="New password" /></WayButton>
    </Row>}
    {google ? <Row name="Google" text={said(offers ? `A Google account signs you in since ${google}.` : `A Google account was joined on ${google}, but nobody can sign in with Google here at the moment.`, stay.google)}>
      {!stay.google && <WayButton label="Take away" about="Take Google away" title="Take Google away?" text="That Google account no longer signs you in here. You can join it again at any time." submit="Take it away" danger step="google" action={dropGoogle} done="Google taken away" />}
    </Row> : offers && <Row name="Google" text="No Google account signs you in.">
      <WayButton label="Join one" about="Join a Google account" title="Join a Google account" text="Google asks which one, and from then on that account signs you in here. We keep the number that Google has for it, and nothing else." submit="Go on to Google" step="google" action={startGoogle} then={({ to }) => location.assign(to)} />
    </Row>}
    {byMail && <Row name="Link by mail" text={`Always possible, at ${email}.`} />}
    <Row name="Every device" text="Ends every session, on this device too, and disconnects your apps. Keys go on.">
      <ConfirmButton variant="secondary" title="Sign out everywhere?" text="Every browser and phone is signed out, this one too, and the apps you connected have to connect again. Keys go on, because servers use them." confirm="Sign out everywhere" action={signOutEverywhere}>Sign out everywhere</ConfirmButton>
    </Row>
  </div>;
}
