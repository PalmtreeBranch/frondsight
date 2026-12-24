import type { Metadata } from "next";
import { notFound } from "next/navigation";
import styles from "@/components/account/account.module.css";
import { DeadLink, NotePage, SignupClosed, WayIn } from "@/components/account/note-page";
import { SignOutButton } from "@/components/account/sign-out";
import { Welcome } from "@/components/account/welcome";
import { invited } from "@/components/account/words.ts";
import { LinkButton } from "@/components/app/link-button";
import { COUNTRIES } from "@/lib/accounts/countries.ts";
import { welcomePage } from "@/lib/accounts/signup.ts";
import { kept } from "@/lib/auth/browser.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { readable } from "@/lib/core/website.ts";
import { signupReady } from "@/lib/operator.ts";
import { text, type Search } from "@/lib/page.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "Set up your account" } : {});
/** Behind the link for signing up. Opening it uses nothing up, because mail programs do that too. */
export default async function WelcomePage({ searchParams }: { searchParams: Search }) {
  if (!hosted()) notFound();
  const token = text((await searchParams).token) ?? "", member = await currentMember();
  if (!signupReady()) return <SignupClosed inside={!!member} />;
  const page = await welcomePage(token, (await kept("ask"))?.browser);
  if (!page) return <DeadLink of="signup" inside={!!member} />;
  if (page.taken) return <NotePage title="You have an account already" text={<>There is an account for <strong className={styles.who}>{page.email}</strong> already.{member && member.email !== page.email && <> Here you are signed in as <strong className={styles.who}>{member.email}</strong>.</>}</>}>
    {member && member.email !== page.email ? <SignOutButton next="/login">Sign out</SignOutButton> : <WayIn inside={!!member} />}<LinkButton href="/forgot" variant="secondary" size="md">Lost your password?</LinkButton>
  </NotePage>;
  return <Welcome token={token} email={page.email} me={member?.email} begins={page.begins} invitations={page.invitations.map(invited)} countries={COUNTRIES} google={!!page.google} site={page.site && readable(page.site)} />;
}
