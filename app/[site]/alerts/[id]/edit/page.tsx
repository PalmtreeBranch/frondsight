import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AlertForm } from "@/components/app/alert-form";
import { NotAllowed } from "@/components/app/ask-admin";
import { Page } from "@/components/app/ui";
import { draftOf, formOf } from "@/lib/alerts/form.ts";
import { getRule } from "@/lib/alerts/rules.ts";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { carry } from "@/lib/href.ts";
import { openPage, type Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Edit alert" };

export default async function EditAlert({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), rule = await getRule(site.id, (await params).id);
  if (!rule) notFound();
  if (!can(member.role, "manage")) return <NotAllowed site={site} right="manage" title="Edit alert" />;
  const form = await formOf(site, member.role, rule.kind);
  return <Page title={`Edit "${rule.name}"`} back={{ href: carry(`/${site.id}/alerts/${rule.id}`, query), label: rule.name }}><AlertForm key={rule.id} {...form} id={rule.id} draft={draftOf(rule, form.places)} nouns={plural(site.account_noun)} /></Page>;
}
