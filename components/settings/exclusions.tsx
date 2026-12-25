"use client";
import { useState } from "react";
import { saveExclusions } from "@/app/actions/exclusions";
import { useAct } from "@/components/app/act";
import { useService, useToast } from "@/components/app/providers";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Textarea } from "@/components/arc/textarea/textarea";

type Lists = Record<"paths" | "addresses" | "countries" | "hosts", string>;
const FIELDS: { key: keyof Lists; label: string; placeholder: string; description: string }[] = [
  { key: "paths", label: "Pages", placeholder: "/admin/*", description: "/pricing is that page alone, and /admin/* is /admin with everything below it. Pages count as the reports show them, so you can also paste an address." },
  { key: "hosts", label: "Hosts", placeholder: "staging.example.com", description: "*.example.com is everything below example.com." },
  { key: "addresses", label: "Addresses", placeholder: "203.0.113.7", description: "The IP addresses of your office, or a range such as 203.0.113.0/24." },
  { key: "countries", label: "Countries", placeholder: "Sweden", description: "By name, or with two letters such as SE." },
];

/** What this site does not count. `lately` says how many were left out in the last week, for each list. */
export function Exclusions({ siteId, lists, mine, lately }: { siteId: string; lists: Lists; mine: string | null; lately: Lists }) {
  const [now, setNow] = useState(lists), { busy, error, act } = useAct(), toast = useToast(), { hosted } = useService(), here = mine && now.addresses.split(/[\s,;]+/).includes(mine);
  return <Section title="What is not counted" hint={`One entry in each line. This holds from now on, and what was counted before stays.${hosted ? " What you leave out does not count towards your plan either." : ""}`}>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => saveExclusions(siteId, now), () => toast("Saved")); }}>
      {FIELDS.map(({ key, label, placeholder, description }) => <Textarea key={key} label={label} placeholder={placeholder} description={`${description}${lately[key] ? ` ${lately[key]}` : ""}`} rows={3} value={now[key]} spellCheck={false} autoComplete="off" onChange={event => { const { value } = event.target; setNow(before => ({ ...before, [key]: value })); }} />)}
      {mine && !here && <div><Button type="button" size="sm" variant="secondary" onClick={() => setNow(before => ({ ...before, addresses: `${before.addresses.trim()}\n${mine}`.trim() }))}>Add the address I am using now</Button></div>}
      <p className={ui.hint}>Your address can change. Opening your site once with <code>?frondsight=ignore</code> at the end leaves this browser out for good.</p>
      {error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" loading={busy}>Save</Button></div>
    </form>
  </Section>;
}
