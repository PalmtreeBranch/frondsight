import type { ReactNode } from "react";
import { AuthLayout } from "@/components/app/auth-layout";
import { ForOperator } from "@/components/app/for-operator";
import { LinkButton } from "@/components/app/link-button";
import { Mailto } from "@/components/app/mailto";
import { ui } from "@/components/app/ui";
import { DEAD } from "@/lib/accounts/links.ts";
import { hasCustomers } from "@/lib/launch/own.ts";
import { supportEmail } from "@/lib/operator.ts";
import { Help } from "./help";

/** A page with nothing to fill in: how things are, and where to go from there. */
export const NotePage = ({ title, text, children, foot = <Help /> }: { title: string; text: ReactNode; children: ReactNode; foot?: ReactNode }) => <AuthLayout>
  <div><h1>{title}</h1><p className={ui.lead}>{text}</p></div>
  <div className={ui.row}>{children}</div>
  {foot}
</AuthLayout>;

/** The way on for somebody who has an account. Whoever is `inside` already has signed in. */
export const WayIn = ({ inside }: { inside: boolean }) => (inside ? <LinkButton plain href="/" size="md">Open FrondSight</LinkButton> : <LinkButton href="/login" size="md">Sign in</LinkButton>);

/** In place of the page behind a link that no longer works: one that was used, that is too old, or that never was. */
export function DeadLink({ of, inside }: { of: keyof typeof DEAD; inside: boolean }) {
  const title = of === "invitation" ? "This invitation no longer works" : "This link no longer works";
  return <NotePage title={title} text={DEAD[of].replace(`${title}. `, "")}>
    {of === "email" ? <LinkButton href="/account" size="md">Open your account</LinkButton> : of === "signin" && !inside ? <LinkButton href="/login" size="md">Ask for a new one</LinkButton> : <WayIn inside={inside} />}
    {of === "signup" && !inside && <LinkButton href="/signup" variant="secondary" size="md">Sign up again</LinkButton>}
    {of === "reset" && <LinkButton href="/forgot" variant="secondary" size="md">Ask for a new link</LinkButton>}
  </NotePage>;
}

/** While a setting of the service is missing, or its operator keeps strangers out, nobody new gets in. */
export async function SignupClosed({ inside }: { inside: boolean }) {
  const support = supportEmail(), later = await hasCustomers();
  return <NotePage title={later ? "Nobody new can sign up here at the moment" : "This service is being set up"} text={<>{!later && "You cannot sign up here yet. "}{support ? <>Write to <Mailto address={support} />, and you hear when you can.</> : "Try again later."}</>} foot={<ForOperator />}><WayIn inside={inside} /></NotePage>;
}
