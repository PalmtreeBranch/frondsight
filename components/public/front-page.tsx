import type { Metadata } from "next";
import { AuthLayout } from "@/components/app/auth-layout";
import { LinkButton } from "@/components/app/link-button";
import { ui } from "@/components/app/ui";
import { signupOpen } from "@/lib/operator.ts";

/** What visitors of a service see at "/", and what search engines read about it. Stub: public writes both. */
export const frontMetadata = (): Metadata => ({});
export function FrontPage() {
  return <AuthLayout><div><h1>FrondSight</h1><p className={ui.lead}>Analytics for software that is sold by subscription.</p></div>
    <div className={ui.row}>{signupOpen() && <LinkButton href="/signup" size="md">Create an account</LinkButton>}<LinkButton href="/login" size="md" variant={signupOpen() ? "secondary" : "primary"}>Sign in</LinkButton></div>
  </AuthLayout>;
}
