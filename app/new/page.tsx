import Link from "next/link";
import { redirect } from "next/navigation";
import { Leave } from "@/components/account/sign-out";
import { AskAdmin } from "@/components/app/ask-admin";
import { AuthLayout } from "@/components/app/auth-layout";
import { Frame } from "@/components/app/frame";
import { NewSite } from "@/components/app/new-site";
import { Page, ui } from "@/components/app/ui";
import { ADDS, mayAddSite, sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { requireMember, type Member } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { NO_WEBSITE, readable, websiteOf } from "@/lib/core/website.ts";
import type { HomeMoney } from "@/lib/money/guess.ts";
import { homeMoney } from "@/lib/money/home.ts";
import { text, type Search } from "@/lib/page.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const metadata = { title: "Add a site" };
export const dynamic = "force-dynamic";
export default async function New({ searchParams }: { searchParams: Search }) {
  const [member, query] = await Promise.all([requireMember(), searchParams]);
  // The website that they wrote on the front page has come along. What is none is not repeated, because anybody can put words into a link.
  const typed = text(query.site), site = websiteOf(typed), first = { money: homeMoney(), website: site && readable(site), problem: typed && !site ? NO_WEBSITE : undefined };
  if (hosted()) return onService(member, first, text(query.workspace));
  const [sites, places] = await Promise.all([sitesFor(member.id), workspacesFor(member.id)]), foot = sites.length > 0 && <Link className={ui.link} href="/">Cancel</Link>;
  if (places.some(mayAddSite)) return <NewSite foot={foot} {...first} />;
  const ask = places[0] && <> <AskAdmin workspace={places[0].id} /></>;
  if (sites.length) return <AuthLayout><div><h1>Add a site</h1><p className={ui.lead}>{ADDS}{ask}</p></div><Link className={ui.link} href="/">Go to the overview</Link></AuthLayout>;
  const [title, why] = places.some(place => !place.all) ? ["No site left", "None of your sites here is left."] : ["No site yet", "An editor or an admin has to add the first site."];
  return <AuthLayout><div><h1>{title}</h1><p className={ui.lead}>{why}{ask}</p></div><Leave /></AuthLayout>;
}

/** With the workspaces that a new site can go to: they run it, and it is open. `wanted` is the one that the address names. */
async function onService(member: Member, first: { money: HomeMoney; website?: string; problem?: string }, wanted?: string) {
  const all = await workspacesFor(member.id), named = all.find(place => place.id === wanted), run = all.filter(mayAddSite), places: { id: string; name: string }[] = [];
  if (!all.length) redirect("/workspace/new");
  if ((named && !run.includes(named)) || !run.length) return <Frame member={member} workspace={named?.id}><Page narrow title="Add a site" lead={ADDS}>
    <div className={ui.group}>{(named ? [named] : all).map(place => <div key={place.id} className={ui.item}><div className={ui.itemText}><strong>{place.name}</strong><span className={ui.hint}><AskAdmin workspace={place.id} /></span></div></div>)}</div>
  </Page></Frame>;
  for (const { id, name } of run) if ((await standing(id)).reports) places.push({ id, name });
  if (named ? !places.some(place => place.id === named.id) : !places.length) redirect(`/workspace/${(named ?? run[0]).id}`);
  return <Frame member={member} workspace={named?.id ?? (places.length === 1 ? places[0].id : undefined)}><NewSite places={places} chosen={named?.id} {...first} /></Frame>;
}
