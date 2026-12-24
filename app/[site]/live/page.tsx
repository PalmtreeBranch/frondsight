import type { Metadata } from "next";
import { PlacesCredit } from "@/components/app/places-credit";
import { LiveView } from "@/components/live/view";
import { narrowed, openPage, type Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Live" };

export default async function Live({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), { bar } = await narrowed(site, member, query, "single");
  // It says at its end where places are from.
  return <LiveView key={site.id} siteName={site.name} timezone={site.timezone} currency={site.currency} bar={{ ...bar, places: null }} signup={site.signup_event} credit={<PlacesCredit />} wallCredit={<PlacesCredit short />} />;
}
