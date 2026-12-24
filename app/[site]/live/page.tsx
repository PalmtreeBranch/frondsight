import type { Metadata } from "next";
import { PlacesCredit } from "@/components/app/places-credit";
import { LiveView } from "@/components/live/view";
import { openPage } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Live" };

export default async function Live({ params }: { params: Promise<{ site: string }> }) {
  const { site } = await openPage(params);
  return <LiveView key={site.id} siteId={site.id} siteName={site.name} timezone={site.timezone} noun={site.account_noun} signup={site.signup_event} credit={<PlacesCredit />} wallCredit={<PlacesCredit short />} />;
}
