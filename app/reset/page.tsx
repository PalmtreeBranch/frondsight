import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { reset } from "@/app/actions/auth";
import styles from "@/components/account/account.module.css";
import { Help } from "@/components/account/help";
import { DeadLink } from "@/components/account/note-page";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { OtherAccount } from "@/components/account/sign-out";
import { AuthForm, NewPassword, Username } from "@/components/app/auth-form";
import { resetPage } from "@/lib/accounts/password.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { text, type Search } from "@/lib/page.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "New password" } : {});
/** Behind the link for a new password. */
export default async function Reset({ searchParams }: { searchParams: Search }) {
  if (!hosted()) notFound();
  const token = text((await searchParams).token) ?? "", [page, member] = await Promise.all([resetPage(token), currentMember()]);
  if (!page) return <DeadLink of="reset" inside={!!member} />;
  return <AuthForm title={page.first ? "Choose a password" : "Choose a new password"} lead={<>It is for <strong className={styles.who}>{page.email}</strong>.{!page.first && " With it your other devices are signed out, and the apps you connected have to connect again."}</>} action={reset} submit="Save and sign in" again foot={<Help />}>
    {member && member.email !== page.email && <OtherAccount email={member.email} />}
    <input type="hidden" name="token" value={token} />
    <Username email={page.email} /><NewPassword label={page.first ? "Password" : "New password"} />
    {page.google && <Checkbox name="alone" label="Google no longer signs in here" description="A Google account opens your account too. Tick this if it is not yours." />}
  </AuthForm>;
}
