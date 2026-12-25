"use client";
import { useState, type ReactNode } from "react";
import { createProductSites, createSite } from "@/app/actions/site";
import { Input } from "@/components/arc/input/input";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { AuthForm, SendForm } from "./auth-form";
import type { Place } from "./member-shell";
import { Page, ui } from "./ui";
import { useHydrated } from "./use-hydrated";

const title = "Add a site";
const SURFACE_OPTIONS = [
  { value: "both", label: "Marketing + Portal (combined)" },
  { value: "marketing", label: "Marketing site only" },
  { value: "product", label: "Product portal only" },
];

/** On a service `places` are the workspaces that it can go to, and it stands in the frame of the page. */
export function NewSite({ foot, places, chosen }: { foot?: ReactNode; places?: Place[]; chosen?: string }) {
  // The browser knows the time zone, the server does not.
  const zone = useHydrated() ? Intl.DateTimeFormat().resolvedOptions().timeZone : "";
  const [mode, setMode] = useState<"single" | "pair">("single");
  const [split, setSplit] = useState<"subdomain" | "path">("subdomain");

  const lead = mode === "pair"
    ? "Creates two separate sites — one for your public marketing site and one for your signed-in product portal — paired together with route guardrails and one install script."
    : "A site is one product or surface: its website, its app and its servers report to the same place.";

  const workspaceField = places && (places.length > 1
    ? <Select label="Workspace" name="workspace" placeholder="Choose" defaultValue={chosen} options={places.map(({ id, name }) => ({ value: id, label: name }))} required />
    : <input type="hidden" name="workspace" value={places[0].id} />);

  const sharedTail = <>
    <div className={ui.dates}>
      <Input key={zone} label="Time zone" name="timezone" defaultValue={zone || "UTC"} required />
      <Input label="Currency" name="currency" defaultValue="EUR" maxLength={3} required />
    </div>
    <Input label="What is a customer called?" name="account_noun" defaultValue="account" description="Such as account, organization, workspace or venue." maxLength={24} required />
  </>;

  const fields = <>
    <SegmentedControl
      label="Site setup mode"
      fullWidth
      value={mode}
      onValueChange={v => setMode(v as "single" | "pair")}
      options={[
        { value: "single", label: "Single site" },
        { value: "pair", label: "Product: Marketing + Portal" },
      ]}
    />
    {workspaceField}
    {mode === "single" ? <>
      <Input label="Name" name="name" placeholder="Acme" maxLength={60} required />
      <Input label="Domains" name="hostnames" placeholder="acme.com, acme.app" description="Subdomains are included. Leave it empty to accept any domain." autoCapitalize="none" />
      <div className={ui.dates}>
        <Select label="Surface" name="surface" defaultValue="both" options={SURFACE_OPTIONS} />
        <Input label="Product group (optional)" name="product_group" placeholder="Acme" maxLength={60} description="Match another site's group name to pair them." />
      </div>
      {sharedTail}
    </> : <>
      <Input label="Product name" name="product_group" placeholder="Voca Solutions" maxLength={60} description="Creates separate Marketing and Portal sites grouped under this product." required />
      <input type="hidden" name="split" value={split} />
      <SegmentedControl
        label="How Marketing and Portal are separated"
        fullWidth
        value={split}
        onValueChange={v => setSplit(v as "subdomain" | "path")}
        options={[
          { value: "subdomain", label: "Separate subdomains" },
          { value: "path", label: "Same domain paths" },
        ]}
      />
      {split === "subdomain" ? <>
        <Input label="Marketing domain(s)" name="marketing_hostnames" placeholder="vocasolutions.com" description="Public marketing website hostnames." autoCapitalize="none" required />
        <Input label="Portal domain(s)" name="product_hostnames" placeholder="app.vocasolutions.com" description="Signed-in web app or portal hostnames." autoCapitalize="none" required />
      </> : <>
        <Input label="Shared domain(s)" name="shared_hostnames" placeholder="vocasolutions.com" description="Both marketing and portal live on this domain." autoCapitalize="none" required />
        <Input label="Portal path prefixes" name="product_paths" defaultValue="/portal/*, /app/*, /dashboard/*" description="Paths routed to the Portal site; all other paths stay on Marketing." autoCapitalize="none" required />
      </>}
      {sharedTail}
    </>}
  </>;

  const action = mode === "pair" ? createProductSites : createSite;
  const submit = mode === "pair" ? "Create Marketing + Portal sites" : "Add site";
  if (places) return <Page narrow title={title} lead={lead}><SendForm key={mode} card action={action as never} submit={submit}>{fields}</SendForm></Page>;
  return <AuthForm key={mode} title={title} lead={lead} action={action as never} submit={submit} foot={foot}>{fields}</AuthForm>;
}
