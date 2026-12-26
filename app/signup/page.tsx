import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AskForLink } from "@/components/account/ask-for-link";
import { SignupClosed } from "@/components/account/note-page";
import { ui } from "@/components/app/ui";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { facts } from "@/lib/legal/facts.ts";
import { signupOpen } from "@/lib/operator.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "Sign up" } : {});
/** The way in for somebody new: an address first, and all the rest behind the link that goes there. */
export default async function SignUp() {
  if (!hosted()) notFound();
  if (await currentMember()) redirect("/workspace/new");
  if (!signupOpen()) return <SignupClosed inside={false} />;
  const { freePlan } = facts();
  return <AskForLink kind="signup" title={freePlan ? "Start for free" : "Create your account"} lead={[freePlan, "It begins with a link that we send to your email address."].filter(Boolean).join(" ")}
    foot={<p className={ui.hint}>Have an account already? <Link className={ui.link} href="/login">Sign in</Link></p>} />;
}
