import type { Metadata } from "next";
import { Alert } from "@/components/arc/alert/alert";
import { AlertForm } from "@/components/app/alert-form";
import { NotAllowed } from "@/components/app/ask-admin";
import { Page } from "@/components/app/ui";
import { formOf, readDraft } from "@/lib/alerts/form.ts";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { carry } from "@/lib/href.ts";
import { openPage, text, type Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "New alert" };

export default async function NewAlert({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams);
  if (!can(member.role, "manage")) return <NotAllowed site={site} right="manage" title="New alert" />;
  const form = await formOf(site, member.role), given = { draft: text(query.draft), kind: text(query.kind) }, { draft, problem } = readDraft(given, form);
  return <Page title="New alert" lead="Choose what you want to hear about. The preview shows the message, and how often it would have come." back={{ href: carry(`/${site.id}/alerts`, query), label: "Alerts" }}>
    {problem && <Alert tone="warning" title="This alert could not be opened">{problem} You can write it here instead.</Alert>}
    <AlertForm key={JSON.stringify(given)} {...form} draft={draft} nouns={plural(site.account_noun)} />
  </Page>;
}
