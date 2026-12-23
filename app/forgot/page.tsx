import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AskForLink } from "@/components/account/ask-for-link";
import { ui } from "@/components/app/ui";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "Lost password" } : {});
/** The way back in without a password. Also for somebody who is signed in and wants another one, because that takes the old one. */
export default async function Forgot() {
  if (!hosted()) notFound();
  const member = await currentMember();
  return <AskForLink kind="reset" title="Lost your password?" lead="Write the email address of your account, and we send you a link to choose a new password." known={member?.email}
    foot={<p className={ui.hint}>{member ? <Link className={ui.link} href="/account">Back to your account</Link> : <>You know it after all? <Link className={ui.link} href="/login">Sign in</Link></>}</p>} />;
}
