import { AuthLayout } from "@/components/app/auth-layout";
import Link from "next/link";
import { Mailto } from "@/components/app/mailto";
import { ui } from "@/components/app/ui";
import { hosted } from "@/lib/core/env.ts";
import { supportEmail } from "@/lib/operator.ts";
export default function NotFound() {
  const support = supportEmail();
  // On a service the same words for all: they must not tell whether something is there that belongs to others.
  if (hosted()) return <AuthLayout><div><h1>Page not found</h1><p className={ui.lead}>It may have been removed, the address may be wrong, or you are signed in with another account.</p></div>
    <div className={ui.stack}><Link href="/" className={ui.link}>Go to the start</Link>{support && <p className={ui.hint}>Should it be here? Write to <Mailto address={support} />.</p>}</div></AuthLayout>;
  return <AuthLayout><div><h1>Page not found</h1><p className={ui.lead}>It may have been removed, or the address is wrong.</p></div><Link href="/" className={ui.link}>Go to the overview</Link></AuthLayout>;
}
