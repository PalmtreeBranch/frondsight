import Link from "next/link";
import { redirect } from "next/navigation";
import { signInAndJoin } from "@/app/actions/auth";
import styles from "@/components/account/account.module.css";
import { Help } from "@/components/account/help";
import { AuthForm, Password, Username } from "@/components/app/auth-form";
import { ui } from "@/components/app/ui";
import { linkReady } from "@/lib/accounts/signin.ts";
import { kept } from "@/lib/auth/browser.ts";
import { currentMember } from "@/lib/auth/session.ts";

export const metadata = { title: "Join Google" };
export const dynamic = "force-dynamic";
/** Back from Google with an address that has an account. A new way into it takes a proof once, whoever vouches for the address. */
export default async function Joining() {
  const [back, member] = await Promise.all([kept("back"), currentMember()]);
  if (member) redirect(back?.next ?? "/");
  if (!back) redirect("/login?google=strange");
  const byMail = linkReady(), digits = { name: "way", value: "link", label: "Email me six digits instead" };
  return <AuthForm title="Is this your account?" lead={<><strong className={styles.who}>{back.email}</strong> has an account here already. {back.password ? "Give its password once" : "Show once that it is yours"}, and from then on Google signs you in too.</>}
    action={signInAndJoin} submit={back.password || !byMail ? "Sign in" : "Email me six digits"} other={back.password && byMail ? digits : undefined}
    foot={<div className={ui.stack}><p className={ui.hint}><Link className={ui.link} href="/login">Sign in another way</Link></p><Help /></div>}>
    {back.password || !byMail ? <><Username email={back.email} /><Password /></> : <input type="hidden" name={digits.name} value={digits.value} />}
  </AuthForm>;
}
