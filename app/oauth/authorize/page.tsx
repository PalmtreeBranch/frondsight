import type { Metadata } from "next";
import { AuthLayout } from "@/components/app/auth-layout";
import { Consent } from "@/components/app/consent";
import { LinkButton } from "@/components/app/link-button";
import { ui } from "@/components/app/ui";
import { readAsk, receiver } from "@/lib/auth/oauth.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { listSites } from "@/lib/core/sites.ts";
import { requestOrigin } from "@/lib/origin.ts";
import type { Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Connect an app" };
/** Where an app such as Claude sends somebody to ask whether it may read the reports. */
export default async function Authorize({ searchParams }: { searchParams: Search }) {
  const member = await requireMember(), query = await searchParams, asked = await readAsk(query, await requestOrigin());
  if (!asked.ask) return <AuthLayout><div><h1>This app cannot connect</h1><p className={ui.lead}>{asked.problem}</p></div>
    <div className={ui.row}>{asked.back && <LinkButton href={asked.back} plain>Back to the app</LinkButton>}<LinkButton href="/" variant={asked.back ? "secondary" : "primary"}>Open FrondSight</LinkButton></div></AuthLayout>;
  const { ask, back } = asked, sites = (await listSites()).map(site => ({ id: site.id, name: site.name }));
  return <Consent query={Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string"))} app={ask.name} {...receiver(ask.redirect)} back={back} email={member.email} sites={sites} />;
}
