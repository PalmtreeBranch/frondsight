import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { FrontPage, frontMetadata } from "@/components/public/front-page";
import { sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { currentMember, requireMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? frontMetadata() : {});

/** Leads to the site that can be read, to all of them when there are several, and without one to what has to happen before there is one. */
export default async function Home() {
  const member = hosted() ? await currentMember() : await requireMember();
  if (!member) return <FrontPage />;
  const open: string[] = [];
  for (const site of await sitesFor(member.id)) if ((await standing(site.workspace_id)).reports) open.push(site.id);
  if (open.length) redirect(open.length > 1 ? "/sites" : `/${open[0]}`);
  if (!hosted()) redirect("/new");
  const places = await workspacesFor(member.id), run = places.filter(place => can(place.role, "manage"));
  for (const place of run) if ((await standing(place.id)).reports) redirect(`/new?workspace=${place.id}`);
  redirect(places.length ? `/workspace/${(run[0] ?? places[0]).id}` : "/workspace/new");
}
