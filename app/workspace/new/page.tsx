import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { makeWorkspace } from "@/app/actions/account";
import { CompanyFields } from "@/components/account/company-fields";
import { Invitations } from "@/components/account/invitations";
import { invited } from "@/components/account/words.ts";
import { SendForm } from "@/components/app/auth-form";
import { Frame } from "@/components/app/frame";
import { LinkButton } from "@/components/app/link-button";
import { Mailto } from "@/components/app/mailto";
import { Notice } from "@/components/app/notice";
import { Page, Section, ui } from "@/components/app/ui";
import { COUNTRIES } from "@/lib/accounts/countries.ts";
import { newWorkspacePage } from "@/lib/accounts/signup.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { signupReady, supportEmail } from "@/lib/operator.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "New workspace" } : {});
/** One more workspace, or the next one for somebody who is in none. That is where they arrive from the start. */
export default async function NewWorkspace() {
  if (!hosted()) notFound();
  const member = await requireMember(), { begins, invitations, alone } = await newWorkspacePage(member.id), support = supportEmail();
  return <Frame member={member}>
    <div className={ui.notices}>{alone && <Notice title="You are in no workspace at the moment" action={<LinkButton href="/account" variant="secondary">Your account</LinkButton>}>Make one of your own here, or ask somebody to invite you to theirs.</Notice>}</div>
    <Page narrow title="New workspace" lead="For one company, with its sites, its people and its plan.">
      {invitations.length > 0 && <Section title="Open invitations"><Invitations invitations={invitations.map(invited)} /></Section>}
      {signupReady() ? <SendForm card action={makeWorkspace} submit="Create workspace"><CompanyFields countries={COUNTRIES} begins={begins} /></SendForm>
        : <p className={ui.card}>You cannot make a workspace here yet.{support && <> Write to <Mailto address={support} />, and you hear when you can.</>}</p>}
    </Page>
  </Frame>;
}
