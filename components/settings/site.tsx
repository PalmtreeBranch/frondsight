"use client";
import { useState, type ReactNode } from "react";
import type { Result } from "@/app/actions/run";
import { countedAnew, deleteSite, saveSite } from "@/app/actions/site";
import { useAct } from "@/components/app/act";
import { anewText, type Anew } from "@/components/app/count-in";
import { useTitles } from "@/components/app/event-titles";
import { useService } from "@/components/app/providers";
import { TimeZone } from "@/components/app/time-zone";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { AIMS, aimEvent } from "@/lib/aim.ts";
import { CLOSE_DAYS } from "@/lib/billing/plans.ts";
import { an, count } from "@/lib/format.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { SaveForm } from "./save-form";

export interface SiteValues { id: string; name: string; hostnames: string[]; timezone: string; currency: string; account_noun: string; signup_event: string; account_label_prop: string | null; account_link_template: string | null; privacy_guard: boolean; retention_months: number | null; short_days: number; aim: string | null; convert: boolean; own_accounts: boolean; accounts_fixed: boolean }
const EARLY = [[0, "Counts as lost"], [1, "Does not count within a day"], [3, "Does not count within 3 days"], [7, "Does not count within a week"], [14, "Does not count within 14 days"], [30, "Does not count within 30 days"]] as const;
const KEEP = [[0, "For good"], [3, "3 months"], [6, "6 months"], [12, "1 year"], [24, "2 years"], [36, "3 years"], [60, "5 years"]] as const;
/** `most` is how many months a service keeps, and with it goes that the guard for visitors' data stays on. `ask` says who can change what belongs to the data of the workspace, for somebody who cannot. */
export function SiteForm({ site, nouns, events, most, counting, ask }: { /** Whom to ask, for somebody who may not say how long visits are kept. */ ask: ReactNode; site: SiteValues; nouns: string; events: string[]; most?: number; /** How far counting again has come, while it is at it. */ counting: { waits: true } | { waits: false; done: number; all: number } | null }) {
  const titles = useTitles(), own = [...new Set([...events, ...(aimEvent(site.aim) ? [aimEvent(site.aim)!] : [])])];
  const keep = most ? KEEP.filter(([months]) => months === (site.retention_months ?? 0) || (months > 0 && months <= most)) : KEEP;
  const [anew, setAnew] = useState<{ code: string; off: boolean; amounts: Anew; answer: (yes: boolean) => void }>(), answer = (yes: boolean) => { anew?.answer(yes); setAnew(undefined); };
  // What a change of the currency means is said before it is saved, and only when there is something to count anew.
  const save = async (form: FormData): Promise<Result> => {
    const code = String(form.get("currency")).trim().toUpperCase(), off = form.get("convert") !== "on";
    if (code !== site.currency || off === site.convert) {
      const found = await countedAnew(site.id, code);
      if (!found.ok) return found;
      if (Object.values(found.amounts).some(Boolean) && !(await new Promise<boolean>(answer => setAnew({ code, off, amounts: found.amounts, answer })))) return { ok: false, error: "Nothing was saved. Choose Save changes again when you are ready." };
    }
    return saveSite(site.id, form);
  };
  return <><SaveForm action={save} done="Site saved">
    <div className={ui.fields}>
      <Input label="Name" name="name" defaultValue={site.name} maxLength={60} required /><Input label="Domains" name="hostnames" defaultValue={site.hostnames.join(", ")} description="Separate several with a comma. Subdomains are included. Visits from other domains are ignored, and an empty field accepts any." autoCapitalize="none" />
      <TimeZone value={site.timezone} /><Input label="Currency" name="currency" defaultValue={site.currency} maxLength={3} required />
      <Input label="What is a customer called?" name="account_noun" defaultValue={site.account_noun} maxLength={24} required /><Input label="Signup event" name="signup_event" defaultValue={site.signup_event} list="events" description="Links a new customer to the visit it came from." autoCapitalize="none" required />
      <Input label="Property shown with the id" name="account_label_prop" defaultValue={site.account_label_prop ?? ""} placeholder="plan" description="Such as the plan or the country. Not a name." autoCapitalize="none" />
      <Input label="Link to a customer in your app" name="account_link_template" type="url" defaultValue={site.account_link_template ?? ""} placeholder="https://admin.acme.com/orgs/{id}" />
    </div>
    <div className={ui.stack}><Switch name="convert" label="Count other currencies as well" defaultChecked={site.convert} />
      <p className={ui.hint}>Payments, subscriptions and costs in another currency are converted into the one above, by the last rate that the European Central Bank had published before their day. What they were is kept, so you can switch this off again.{counting && ` ${counting.waits ? "The rates have not arrived yet. The amounts are counted as soon as they have." : counting.all ? `${count(counting.done)} of ${count(counting.all)} payments are counted so far. The rest follows by itself.` : "The amounts are being counted right now."}`}</p></div>
    <Select label={`Do several people share one ${site.account_noun}?`} name="shares" defaultValue={!site.accounts_fixed ? "auto" : site.own_accounts ? "shared" : "user"} options={[{ value: "auto", label: "Found out by itself" }, { value: "shared", label: "Yes, such as a team or a company" }, { value: "user", label: "No, each user is one" }]}
      description={site.accounts_fixed ? "If each user is one, a user id is enough for everything." : site.own_accounts ? `Right now they do, because your server or your database named ${nouns} that are none of your users.` : `Right now each user is one. That changes when your server or your database names ${an(site.account_noun)} that is no user.`} />
    <Select label="Main figure of the overview" name="aim" defaultValue={site.aim ?? "auto"} options={[{ value: "auto", label: "The one closest to money" }, ...Object.entries(AIMS).map(([value, label]) => ({ value, label: value === "signups" ? `New ${nouns}` : label })), ...own.map(name => ({ value: `event:${name}`, label: eventTitle(name, titles) }))]} description="What your visitors are held against, in the chart and in every list. The others are one click away." />
    {ask ? <div className={ui.itemText}><strong>Keep visits and events</strong><span className={ui.hint}>{KEEP.find(([months]) => months === (site.retention_months ?? 0))?.[1] ?? `${site.retention_months} months`}. {ask}</span></div> : <Select label="Keep visits and events" name="retention_months" defaultValue={String(site.retention_months ?? 0)} options={(keep.some(([months]) => months === (site.retention_months ?? 0)) ? keep : [...keep, [site.retention_months!, `${site.retention_months} months`] as const]).map(([months, label]) => ({ value: String(months), label }))} description="Older ones are deleted every few minutes. Payments, leads and customers stay." />}
    <Select label="A subscription that ends soon after it began" name="short_days" defaultValue={String(site.short_days)} options={(EARLY.some(([days]) => days === site.short_days) ? EARLY : [...EARLY, [site.short_days, `Does not count within ${site.short_days} days`] as const]).map(([days, label]) => ({ value: String(days), label }))} description="Tests and mistakes look like customers who left. Leave them out if yours end within days." />
    <datalist id="events">{events.map(name => <option key={name} value={name} />)}</datalist>
    {!most && !ask && <><Switch name="privacy_guard" label="Drop values that look personal" defaultChecked={site.privacy_guard} />
    <p className={ui.hint}>Email addresses, phone numbers and long free text are removed before anything is stored. Keep this on unless you have a reason not to.</p></>}
  </SaveForm>
  <Dialog open={!!anew} onOpenChange={open => { if (!open) answer(false); }}>{anew && <DialogContent title={anew.code !== site.currency ? `Show this site in ${anew.code}?` : anew.off ? "Stop converting other currencies?" : "Convert other currencies?"} description={anewText(anew.amounts, anew.off)}><div className={ui.form}>
    {anew.off && <p>Other currencies are not converted then, so payments in anything but {anew.code} stand apart and are in no sum.</p>}
    <div className={ui.row}><Button onClick={() => answer(true)}>{anew.code !== site.currency ? `Show in ${anew.code}` : anew.off ? "Stop converting" : "Convert them"}</Button><Button variant="secondary" onClick={() => answer(false)}>Cancel</Button></div>
  </div></DialogContent>}</Dialog></>;
}

/** `left` says what stays behind at the domain of its owner. */
export function DeleteSite({ siteId, name, left }: { siteId: string; name: string; left?: string }) {
  const [typed, setTyped] = useState(""), { busy, error, act } = useAct(), { hosted, support } = useService();
  const goes = hosted ? `It closes at once: nobody can open it, and nothing is taken in any more. ${CLOSE_DAYS} days later every event, funnel, alert and key of this site is deleted.${support ? ` Until then you can write to ${support} to get it back.` : ""}` : "Every event, funnel, alert and key of this site is removed for good.";
  return <Dialog><DialogTrigger asChild><Button variant="danger" size="sm">Delete site</Button></DialogTrigger><DialogContent title={`Delete ${name}?`} description={left ? `${goes} ${left}` : goes}>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => deleteSite(siteId, typed)); }}>
      <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" />{error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete this site</Button></div>
    </form></DialogContent></Dialog>;
}
