"use client";
import { useState } from "react";
import { deleteSite, saveSite } from "@/app/actions/site";
import { useAct } from "@/components/app/act";
import { useService } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { AIMS, aimEvent } from "@/lib/aim.ts";
import { CLOSE_DAYS } from "@/lib/billing/plans.ts";
import { count } from "@/lib/format.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import type { RouteRules, SiteSurface } from "@/lib/core/sites.ts";
import { SaveForm } from "./save-form";

export interface SiteValues { id: string; name: string; hostnames: string[]; timezone: string; currency: string; account_noun: string; signup_event: string; account_label_prop: string | null; account_link_template: string | null; privacy_guard: boolean; retention_months: number | null; short_days: number; aim: string | null; convert: boolean; keep_click_ids: boolean; surface: SiteSurface; product_group: string | null; route_rules: RouteRules }
const SURFACES = [{ value: "both", label: "Marketing + Portal (combined)" }, { value: "marketing", label: "Marketing site" }, { value: "product", label: "Product portal" }];
const EARLY = [[0, "Counts as lost"], [1, "Does not count within a day"], [3, "Does not count within 3 days"], [7, "Does not count within a week"], [14, "Does not count within 14 days"], [30, "Does not count within 30 days"]] as const;
const KEEP = [[0, "For good"], [3, "3 months"], [6, "6 months"], [12, "1 year"], [24, "2 years"], [36, "3 years"], [60, "5 years"]] as const;
/** `most` is how many months a service keeps, and with it goes that the guard for visitors' data stays on. */
export function SiteForm({ site, nouns, events, most, counting }: { site: SiteValues; nouns: string; events: string[]; most?: number; /** How far counting again has come, while it is at it. */ counting: { waits: true } | { waits: false; done: number; all: number } | null }) {
  const own = [...new Set([...events, ...(aimEvent(site.aim) ? [aimEvent(site.aim)!] : [])])];
  const keep = most ? KEEP.filter(([months]) => months === (site.retention_months ?? 0) || (months > 0 && months <= most)) : KEEP;
  const rules = site.route_rules ?? {};
  return <SaveForm action={form => saveSite(site.id, form)} done="Site saved">
    <div className={ui.fields}>
      <Input label="Name" name="name" defaultValue={site.name} maxLength={60} required /><Input label="Domains" name="hostnames" defaultValue={site.hostnames.join(", ")} description="Separate several with a comma. Subdomains are included. Visits from other domains are ignored, and an empty field accepts any." autoCapitalize="none" />
      <Input label="Time zone" name="timezone" defaultValue={site.timezone} required /><Input label="Currency" name="currency" defaultValue={site.currency} maxLength={3} required />
      <Select label="Surface" name="surface" defaultValue={site.surface} options={SURFACES} description="Tailors sidebar navigation and overview metrics for Marketing or Portal." />
      <Input label="Product group" name="product_group" defaultValue={site.product_group ?? ""} placeholder="Voca Solutions" maxLength={60} description="Sites in the same workspace with the same product group pair together." />
      <Input label="What is a customer called?" name="account_noun" defaultValue={site.account_noun} maxLength={24} required /><Input label="Signup event" name="signup_event" defaultValue={site.signup_event} list="events" description="Links a new customer to the visit it came from." autoCapitalize="none" required />
      <Input label="Property shown with the id" name="account_label_prop" defaultValue={site.account_label_prop ?? ""} placeholder="plan" description="Such as the plan or the country. Not a name." autoCapitalize="none" />
      <Input label="Link to a customer in your app" name="account_link_template" type="url" defaultValue={site.account_link_template ?? ""} placeholder="https://admin.acme.com/orgs/{id}" />
    </div>
    <div className={ui.fields}>
      <Input label="Only count hosts" name="include_hosts" defaultValue={(rules.includeHosts ?? []).join(", ")} placeholder="app.example.com" description="Optional route guardrail: only count visits matching these exact or *.domain hosts." autoCapitalize="none" />
      <Input label="Only count paths" name="include_paths" defaultValue={(rules.includePaths ?? []).join(", ")} placeholder="/portal/*, /app/*" description="Optional route guardrail: only count paths matching these globs." autoCapitalize="none" />
      <Input label="Never count paths" name="exclude_paths" defaultValue={(rules.excludePaths ?? []).join(", ")} placeholder="/portal/*, /app/*" description="Optional route guardrail: leave out paths belonging to the other surface." autoCapitalize="none" />
    </div>
    <div className={ui.stack}><Switch name="convert" label="Count other currencies as well" defaultChecked={site.convert} />
      <p className={ui.hint}>Payments, subscriptions and costs in another currency are converted into the one above, by the last rate that the European Central Bank had published before their day. What they were is kept, so you can switch this off again.{counting && ` ${counting.waits ? "The rates have not arrived yet. The amounts are counted as soon as they have." : counting.all ? `${count(counting.done)} of ${count(counting.all)} payments are counted so far. The rest follows by itself.` : "The amounts are being counted right now."}`}</p></div>
    <div className={ui.stack}><Switch name="keep_click_ids" label="Keep ad click ids for conversion uploads" defaultChecked={site.keep_click_ids} />
      <p className={ui.hint}>Keeps Google and Microsoft ad click ids (gclid, gbraid, wbraid, msclkid) for 90 days on visits where the visitor agreed to a lasting id, so you can export offline conversions.</p></div>
    <Select label="Main figure of the overview" name="aim" defaultValue={site.aim ?? "auto"} options={[{ value: "auto", label: "The one closest to money" }, ...Object.entries(AIMS).map(([value, label]) => ({ value, label: value === "signups" ? `New ${nouns}` : label })), ...own.map(name => ({ value: `event:${name}`, label: humanEvent(name) }))]} description="What your visitors are held against, in the chart and in every list. The others are one click away." />
    <Select label="Keep visits and events" name="retention_months" defaultValue={String(site.retention_months ?? 0)} options={(keep.some(([months]) => months === (site.retention_months ?? 0)) ? keep : [...keep, [site.retention_months!, `${site.retention_months} months`] as const]).map(([months, label]) => ({ value: String(months), label }))} description="Older ones are deleted every few minutes. Payments, leads and customers stay." />
    <Select label="A subscription that ends soon after it began" name="short_days" defaultValue={String(site.short_days)} options={(EARLY.some(([days]) => days === site.short_days) ? EARLY : [...EARLY, [site.short_days, `Does not count within ${site.short_days} days`] as const]).map(([days, label]) => ({ value: String(days), label }))} description="Tests and mistakes look like customers who left. Leave them out if yours end within days." />
    <datalist id="events">{events.map(name => <option key={name} value={name} />)}</datalist>
    {!most && <><Switch name="privacy_guard" label="Drop values that look personal" defaultChecked={site.privacy_guard} />
    <p className={ui.hint}>Email addresses, phone numbers and long free text are removed before anything is stored. Keep this on unless you have a reason not to.</p></>}
  </SaveForm>;
}

export function DeleteSite({ siteId, name }: { siteId: string; name: string }) {
  const [typed, setTyped] = useState(""), { busy, error, act } = useAct(), { hosted, support } = useService();
  const goes = hosted ? `It closes at once: nobody can open it, and nothing is taken in any more. ${CLOSE_DAYS} days later every event, funnel, alert and key of this site is deleted.${support ? ` Until then you can write to ${support} to get it back.` : ""}` : "Every event, funnel, alert and key of this site is removed for good.";
  return <Dialog><DialogTrigger asChild><Button variant="danger" size="sm">Delete site</Button></DialogTrigger><DialogContent title={`Delete ${name}?`} description={goes}>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => deleteSite(siteId, typed)); }}>
      <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" />{error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete this site</Button></div>
    </form></DialogContent></Dialog>;
}
