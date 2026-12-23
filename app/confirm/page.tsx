import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ConfirmAddress } from "@/components/account/confirm-address";
import { DeadLink } from "@/components/account/note-page";
import { confirmPage } from "@/lib/accounts/address.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { text, type Search } from "@/lib/page.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "New address" } : {});
/** Behind the link that went to the new address of an account. */
export default async function Confirm({ searchParams }: { searchParams: Search }) {
  if (!hosted()) notFound();
  const token = text((await searchParams).token) ?? "", member = await currentMember(), page = await confirmPage(token, member?.id);
  return page ? <ConfirmAddress token={token} email={page.email} step={page.step} /> : <DeadLink of="email" inside={!!member} />;
}
