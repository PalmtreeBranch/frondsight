import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { currentMember } from "@/lib/auth/session.ts";
import { botSettings } from "@/lib/bots/settings.ts";
import { plural } from "@/lib/core/sites.ts";
import { demoSite, GUEST } from "@/lib/demo/guest.ts";
import { titles } from "@/lib/event-names.ts";
import { billingReady, signupOpen } from "@/lib/operator.ts";
import { readable } from "@/lib/core/website.ts";
import { DemoBar } from "./demo-bar";
import { EventTitles } from "./event-titles";
import { AppShell } from "./shell";

/** The frame of the open demo: the same as around a site of one's own, without what a guest can do nothing with. What they choose holds as long as the page is open, because nobody is there to keep it for. */
export async function DemoFrame({ children }: { children: ReactNode }) {
  const [site, member] = await Promise.all([demoSite(), currentMember()]);
  if (!site) notFound();
  const start = signupOpen() ? (billingReady() ? "Start a free trial" : "Create an account") : undefined, guest = { member: member?.email, start };
  return <EventTitles titles={await titles(site.id)}><AppShell siteId={site.id} email="" password={false} mail={false} role={GUEST.role} adds={false} nouns={plural(site.account_noun)} bots={!botSettings(site).hidden} guest={guest}
    sites={[{ id: site.id, name: site.name, icon: null, hosts: site.hostnames.map(readable) }]}>
    <DemoBar guest={guest} />
    {children}
  </AppShell></EventTitles>;
}
