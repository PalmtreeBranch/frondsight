import { signInByLink } from "@/app/actions/auth";
import styles from "@/components/account/account.module.css";
import { Help } from "@/components/account/help";
import { DeadLink } from "@/components/account/note-page";
import { OtherAccount } from "@/components/account/sign-out";
import { AuthForm } from "@/components/app/auth-form";
import { linkPage } from "@/lib/accounts/signin.ts";
import { kept } from "@/lib/auth/browser.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { text, type Search } from "@/lib/page.ts";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
/** Behind the link of a mail to sign in with. It always asks, because programs that look through mails open links too, and would use it up. */
export default async function LinkPage({ searchParams }: { searchParams: Search }) {
  const token = text((await searchParams).token) ?? "", [ask, member] = await Promise.all([kept("ask"), currentMember()]), page = await linkPage(token, ask?.browser);
  if (!page) return <DeadLink of="signin" inside={!!member} />;
  return <AuthForm title="Sign in to FrondSight" lead={<>It is for <strong className={styles.who}>{page.email}</strong>.{page.google && " From then on your Google account signs you in too."}</>} action={signInByLink} submit="Sign in" again foot={<Help />}>
    {member && member.email !== page.email && <OtherAccount email={member.email} />}
    <input type="hidden" name="token" value={token} />
  </AuthForm>;
}
