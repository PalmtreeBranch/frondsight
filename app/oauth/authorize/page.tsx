import type { Metadata } from "next";
import { AuthLayout } from "@/components/app/auth-layout";
import { Consent, type Place } from "@/components/app/consent";
import { LinkButton } from "@/components/app/link-button";
import { ui } from "@/components/app/ui";
import { siteChoice } from "@/components/settings/key-rows.ts";
import { readAsk, receiver } from "@/lib/auth/oauth.ts";
import { sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { within, type Right } from "@/lib/auth/roles.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { requestOrigin } from "@/lib/origin.ts";
import type { Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Connect an app" };
/** Where somebody can let an app in, with what they may do there and as far as the app asks for it. An install of one's own has one workspace, and never says so. */
async function placesOf(memberId: string, asked: readonly Right[]): Promise<Place[]> {
  const [places, sites] = await Promise.all([workspacesFor(memberId), sitesFor(memberId)]);
  return places.map(({ id, name, role, all }) => ({ id, name, all, rights: within(asked, role), sites: sites.filter(site => site.workspace_id === id).map(siteChoice) })).filter(place => place.sites.length);
}

/** Where an app such as Claude sends somebody to ask whether it may read the reports. */
export default async function Authorize({ searchParams }: { searchParams: Search }) {
  const member = await requireMember(), query = await searchParams, asked = await readAsk(query, await requestOrigin(), member.id), places = asked.ask ? await placesOf(member.id, asked.ask.rights) : [];
  if (!asked.ask || !places.length) return <AuthLayout><div><h1>This app cannot connect</h1><p className={ui.lead}>{asked.ask ? "There is no site here that you can read." : asked.problem}</p></div>
    <div className={ui.row}>{asked.back && <LinkButton href={asked.back} plain>Back to the app</LinkButton>}<LinkButton href="/" variant={asked.back ? "secondary" : "primary"}>Open FrondSight</LinkButton></div></AuthLayout>;
  const { ask, back } = asked;
  return <Consent query={Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string"))} app={ask.name} {...receiver(ask.redirect)} back={back} email={member.email} places={places} />;
}
