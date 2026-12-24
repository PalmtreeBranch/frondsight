import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Join } from "@/components/account/join";
import { DeadLink } from "@/components/account/note-page";
import { joinPage } from "@/lib/accounts/invitations.ts";
import { googleReady } from "@/lib/auth/google.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { date } from "@/lib/format.ts";
import { text, type Search } from "@/lib/page.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "Invitation" } : {});
/** Behind the link of an invitation. It works while signing up is closed too, because an admin has asked for this person. */
export default async function JoinPage({ searchParams }: { searchParams: Search }) {
  if (!hosted()) notFound();
  const token = text((await searchParams).token) ?? "", member = await currentMember(), page = await joinPage(token, member?.id);
  if (!page) return <DeadLink of="invitation" inside={!!member} />;
  return <Join token={token} email={page.email} workspace={page.workspace} role={page.role} sites={page.sites} by={page.by} until={date(page.expires_at, "UTC")} step={page.step} me={member?.email} google={googleReady()} />;
}
