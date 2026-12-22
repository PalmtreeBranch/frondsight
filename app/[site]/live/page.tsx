import type { Metadata } from "next";
import { LiveView } from "@/components/app/live-view";
import { Page } from "@/components/app/ui";
import { openPage } from "@/lib/page.ts";
export const metadata: Metadata = { title: "Live" };
export default async function Live({ params }: { params: Promise<{ site: string }> }) {
  const { site } = await openPage(params);
  return <Page title="Live" lead="Who is on the site, and the latest events from everywhere. It updates every five seconds."><LiveView siteId={site.id} timezone={site.timezone} labelProp={site.account_label_prop} /></Page>;
}
