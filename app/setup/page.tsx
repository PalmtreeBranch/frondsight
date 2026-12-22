import { redirect } from "next/navigation";
import { setUp } from "@/app/actions/auth";
import { AuthForm, EmailField, HttpsNotice, NewPassword } from "@/components/app/auth-form";
import { Input } from "@/components/arc/input/input";
import { publicUrl } from "@/lib/alerts/notify.ts";
import { hasMembers } from "@/lib/auth/session.ts";

export const metadata = { title: "Set up" };
export const dynamic = "force-dynamic";
export default async function Setup() {
  if (await hasMembers()) redirect("/login");
  return <AuthForm title="Create the first admin" lead="This account manages sites, data sources and who else can sign in." action={setUp} submit="Create admin">
    <HttpsNotice address={publicUrl()} />
    <EmailField /><NewPassword />
    {process.env.SETUP_CODE && <Input label="Setup code" name="code" description="The value of SETUP_CODE on the server." autoComplete="off" required />}
  </AuthForm>;
}
