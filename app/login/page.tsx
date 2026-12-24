import Link from "next/link";
import { redirect } from "next/navigation";
import { signIn } from "@/app/actions/auth";
import { AuthForm, EmailField, HttpsNotice, Password } from "@/components/app/auth-form";
import { ForOperator } from "@/components/app/for-operator";
import { Mailto } from "@/components/app/mailto";
import { ui } from "@/components/app/ui";
import { ownPath } from "@/lib/auth/rules.ts";
import { currentMember, needsSetup } from "@/lib/auth/session.ts";
import { hosted, publicUrl } from "@/lib/core/env.ts";
import { isEmpty } from "@/lib/launch/own.ts";
import { signupOpen, supportEmail } from "@/lib/operator.ts";
import { text, type Search } from "@/lib/page.ts";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
export default async function Login({ searchParams }: { searchParams: Search }) {
  const next = ownPath(text((await searchParams).next));
  if (await currentMember()) redirect(next ?? "/");
  if (await needsSetup()) redirect("/setup");
  return <AuthForm title="Sign in" lead={hosted() ? "With the email address and the password of your account." : "Ask an admin of this install if you need access."} action={signIn} submit="Sign in" foot={hosted() ? <Service /> : <details><summary className={ui.link}>Lost your password?</summary><div className={ui.stack}>
    <p className={ui.hint}>An admin can give you a new one under Settings, Team. If you are the only admin, make one on the server:</p>
    <p className={ui.address}><span>docker compose exec app node scripts/frondsight.ts password you@example.com</span></p>
  </div></details>}>
    <HttpsNotice address={publicUrl()} />
    {next && <input type="hidden" name="next" value={next} />}
    <EmailField /><Password />
  </AuthForm>;
}

/** Where to go without a password, without an account, and with any other trouble. */
async function Service() {
  const support = supportEmail();
  return <div className={ui.stack}>
    <Link className={ui.link} href="/forgot">Lost your password?</Link>
    {signupOpen() && <p className={ui.hint}>No account yet? <Link className={ui.link} href="/signup">Create one</Link></p>}
    {support && <p className={ui.hint}>Something else? Write to <Mailto address={support} />.</p>}
    {(await isEmpty()) && <ForOperator account />}
  </div>;
}
