"use client";
import type { ReactNode } from "react";
import { createSite } from "@/app/actions/site";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { AuthForm } from "./auth-form";
import { useHydrated } from "./use-hydrated";
import { ui } from "./ui";

/** With one workspace, `places` is left out and nothing is asked. */
export function NewSite({ foot, places, chosen }: { foot?: ReactNode; places?: { id: string; name: string }[]; chosen?: string }) {
  // The browser knows the time zone, the server does not.
  const zone = useHydrated() ? Intl.DateTimeFormat().resolvedOptions().timeZone : "";
  return <AuthForm title="Add a site" lead="A site is one product: its website, its app and its servers report to the same place." action={createSite as never} submit="Add site" foot={foot}>
    {places && <Select label="Workspace" name="workspace" placeholder="Choose" defaultValue={chosen} options={places.map(({ id, name }) => ({ value: id, label: name }))} required />}
    <Input label="Name" name="name" placeholder="Acme" maxLength={60} required />
    <Input label="Domains" name="hostnames" placeholder="acme.com, acme.app" description="Subdomains are included. Leave it empty to accept any domain." autoCapitalize="none" />
    <div className={ui.dates}>
      <Input key={zone} label="Time zone" name="timezone" defaultValue={zone || "UTC"} required />
      <Input label="Currency" name="currency" defaultValue="EUR" maxLength={3} required />
    </div>
    <Input label="What is a customer called?" name="account_noun" defaultValue="account" description="Such as account, organization, workspace or venue." maxLength={24} required />
  </AuthForm>;
}
