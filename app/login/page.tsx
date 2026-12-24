import Link from "next/link";
import { redirect } from "next/navigation";
import { signIn } from "@/app/actions/auth";
import { WithGoogle } from "@/components/account/google";
import { AuthForm, EmailField, HttpsNotice, Password } from "@/components/app/auth-form";
import { ForOperator } from "@/components/app/for-operator";
import { Mailto } from "@/components/app/mailto";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { linkReady } from "@/lib/accounts/signin.ts";
import { lastWay } from "@/lib/auth/browser.ts";
import { googleReady, googleSaid } from "@/lib/auth/google.ts";
import { ownPath } from "@/lib/auth/rules.ts";
import { currentMember, needsSetup } from "@/lib/auth/session.ts";
import { hosted, publicUrl } from "@/lib/core/env.ts";
import { isEmpty } from "@/lib/launch/own.ts";
import { signupOpen, supportEmail } from "@/lib/operator.ts";
import { text, type Search } from "@/lib/page.ts";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
/** With the password, with a link by mail or with Google, as far as this install can do each of them. */
export default async function Login({ searchParams }: { searchParams: Search }) {
  const query = await searchParams, next = ownPath(text(query.next));
  if (await currentMember()) redirect(next ?? "/");
  if (await needsSetup()) redirect("/setup");
  // Why nobody came in with Google. The address only holds a word for it, because anybody can write an address.
  const said = googleSaid(text(query.google)), byMail = linkReady(), google = googleReady(), last = byMail || google ? await lastWay() : undefined;
  return <AuthForm title="Sign in" lead={hosted() ? "With the email address of your account." : "Ask an admin of this install if you need access."} action={signIn} submit="Sign in" last={last === "password"}
    other={byMail ? { name: "way", value: "link", label: "Email me a link instead", last: last === "link" } : undefined}
    before={(said || google) && <>{said && <Alert tone="info" title={said} />}{google && <WithGoogle next={next} last={last === "google"} />}</>}
    foot={hosted() ? <Service /> : <details><summary className={ui.link}>Lost your password?</summary><div className={ui.stack}>
      <p className={ui.hint}>{byMail && "Have a link sent to you, and set a new one under Your account. "}An admin can give you a new one under Settings, Team. If you are the only admin, make one on the server:</p>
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
