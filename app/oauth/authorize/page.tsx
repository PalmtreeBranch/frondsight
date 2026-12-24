import type { Metadata } from "next";
import { AuthLayout } from "@/components/app/auth-layout";
import { Consent } from "@/components/app/consent";
import { LinkButton } from "@/components/app/link-button";
import { ui } from "@/components/app/ui";
import { readAsk, receiver } from "@/lib/auth/oauth.ts";
import { sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { requestOrigin } from "@/lib/origin.ts";
import type { Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Connect an app" };
/** Everything somebody may let an app read. An install of one's own has one workspace, and never says so. */
async function choicesOf(memberId: string) {
  const [places, sites] = await Promise.all([workspacesFor(memberId), sitesFor(memberId)]), several = places.length > 1;
  return { several, choices: places.flatMap(place => {
    const own = sites.filter(site => site.workspace_id === place.id).map(site => ({ reach: { site: site.id }, label: several ? `${site.name}, in ${place.name}` : site.name }));
    // Whoever is in for some sites lets nobody in to more than these. With one or none of them there is no "all" to choose.
    if (!place.all) return own.length > 1 ? [{ reach: { workspace: place.id }, label: several ? `All of your sites in ${place.name}` : "All of your sites" }, ...own] : own;
    return several || own.length !== 1 ? [{ reach: { workspace: place.id }, label: several ? `Every site in ${place.name}, also new ones` : "Every site, also new ones" }, ...own] : own;
  }) };
}

/** Where an app such as Claude sends somebody to ask whether it may read the reports. */
export default async function Authorize({ searchParams }: { searchParams: Search }) {
  const member = await requireMember(), query = await searchParams, [asked, { several, choices }] = await Promise.all([readAsk(query, await requestOrigin()), choicesOf(member.id)]);
  if (!asked.ask || !choices.length) return <AuthLayout><div><h1>This app cannot connect</h1><p className={ui.lead}>{asked.ask ? "There is no site here that you can read." : asked.problem}</p></div>
    <div className={ui.row}>{asked.back && <LinkButton href={asked.back} plain>Back to the app</LinkButton>}<LinkButton href="/" variant={asked.back ? "secondary" : "primary"}>Open FrondSight</LinkButton></div></AuthLayout>;
  const { ask, back } = asked;
  return <Consent query={Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string"))} app={ask.name} {...receiver(ask.redirect)} back={back} email={member.email} choices={choices} ask={several} />;
}
