import { redirect } from "next/navigation";
import { signIn } from "@/app/actions/auth";
import { AuthForm, EmailField, Password } from "@/components/app/auth-form";
import { currentMember, hasMembers } from "@/lib/auth/session.ts";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";
export default async function Login() {
  if (await currentMember()) redirect("/");
  if (!(await hasMembers())) redirect("/setup");
  return <AuthForm title="Sign in" lead="Ask an admin of this install if you need access." action={signIn} submit="Sign in"><EmailField /><Password /></AuthForm>;
}
