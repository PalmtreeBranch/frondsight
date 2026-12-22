import { redirect } from "next/navigation";
import { signIn } from "@/app/actions/auth";
import { AuthForm, EmailField, HttpsNotice, Password } from "@/components/app/auth-form";
import { ui } from "@/components/app/ui";
import { publicUrl } from "@/lib/alerts/notify.ts";
import { ownPath } from "@/lib/auth/rules.ts";
import { currentMember, hasMembers } from "@/lib/auth/session.ts";
import { text, type Search } from "@/lib/page.ts";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
export default async function Login({ searchParams }: { searchParams: Search }) {
  const next = ownPath(text((await searchParams).next));
  if (await currentMember()) redirect(next ?? "/");
  if (!(await hasMembers())) redirect("/setup");
  return <AuthForm title="Sign in" lead="Ask an admin of this install if you need access." action={signIn} submit="Sign in" foot={<details><summary className={ui.link}>Lost your password?</summary><div className={ui.stack}>
    <p className={ui.hint}>An admin can give you a new one under Settings, Team. If you are the only admin, make one on the server:</p>
    <p className={ui.address}><span>docker compose exec app node scripts/frondsight.ts password you@example.com</span></p>
  </div></details>}>
    <HttpsNotice address={publicUrl()} />
    {next && <input type="hidden" name="next" value={next} />}
    <EmailField /><Password />
  </AuthForm>;
}
