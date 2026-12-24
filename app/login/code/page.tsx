import { redirect } from "next/navigation";
import { EnterDigits } from "@/components/account/enter-digits";
import { kept } from "@/lib/auth/browser.ts";
import { currentMember } from "@/lib/auth/session.ts";

export const metadata = { title: "Check your email" };
export const dynamic = "force-dynamic";
/** After asking for a mail to sign in with. Whom it was for stands in this browser and not in the address, so the page is still there after it was loaded again. */
export default async function Code() {
  const [ask, member] = await Promise.all([kept("ask"), currentMember()]);
  // They have opened the link meanwhile.
  if (member) redirect(ask?.next ?? "/");
  if (!ask) redirect("/login");
  return <EnterDigits email={ask.email} asked={ask.at} unproven={ask.unproven} />;
}
