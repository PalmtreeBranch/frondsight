import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { FrontPage, frontMetadata } from "@/components/public/front-page";
import { sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { currentMember, requireMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? frontMetadata() : {});

/** Leads to the first site that can be read, and without one to what has to happen before there is one. */
export default async function Home() {
  const member = hosted() ? await currentMember() : await requireMember();
  if (!member) return <FrontPage />;
  for (const site of await sitesFor(member.id)) if ((await standing(site.workspace_id)).reports) redirect(`/${site.id}`);
  if (!hosted()) redirect("/new");
  const places = await workspacesFor(member.id), run = places.filter(place => place.role === "admin");
  for (const place of run) if ((await standing(place.id)).reports) redirect(`/new?workspace=${place.id}`);
  redirect(places.length ? `/workspace/${(run[0] ?? places[0]).id}` : "/workspace/new");
}
