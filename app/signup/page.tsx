import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import styles from "@/components/account/account.module.css";
import { AskForLink } from "@/components/account/ask-for-link";
import { SignupClosed } from "@/components/account/note-page";
import { ui } from "@/components/app/ui";
import { lastWay } from "@/lib/auth/browser.ts";
import { googleReady } from "@/lib/auth/google.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { NO_WEBSITE, readable, websiteOf } from "@/lib/core/website.ts";
import { facts } from "@/lib/legal/facts.ts";
import { signupOpen } from "@/lib/operator.ts";
import { text, type Search } from "@/lib/page.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "Sign up" } : {});
/** The way in for somebody new: an address first, and all the rest behind the link that goes there. The website that they wrote on the front page goes along, because the mail is often opened in another browser. */
export default async function SignUp({ searchParams }: { searchParams: Search }) {
  if (!hosted()) notFound();
  const typed = text((await searchParams).site), site = websiteOf(typed), after = site && `/new?site=${site}`;
  if (await currentMember()) redirect(after ?? "/workspace/new");
  if (!signupOpen()) return <SignupClosed inside={false} />;
  const { trial } = facts(), google = googleReady();
  return <AskForLink kind="signup" title={trial ? "Start your free trial" : "Create your account"} lead={<>{[trial, google ? "" : "It begins with a link that we send to your email address."].filter(Boolean).join(" ")}{site && <> Then you add <strong className={styles.who}>{readable(site)}</strong>.</>}</>}
    site={site} wrong={typed && !site ? NO_WEBSITE : undefined} google={google ? { next: after, site, last: (await lastWay()) === "google" } : undefined}
    foot={<p className={ui.hint}>Have an account already? <Link className={ui.link} href="/login">Sign in</Link></p>} />;
}
