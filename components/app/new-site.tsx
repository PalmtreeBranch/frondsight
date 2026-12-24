"use client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createSite, type Twin } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { hostIn, NO_WEBSITE } from "@/lib/core/typed.ts";
import { currencyAt, type HomeMoney } from "@/lib/money/guess.ts";
import { useAct } from "./act";
import { AuthLayout } from "./auth-layout";
import { LinkButton } from "./link-button";
import type { Place } from "./member-shell";
import { TimeZone, zoneHere } from "./time-zone";
import { cx, Page, ui } from "./ui";
import { useHydrated } from "./use-hydrated";

const title = "Add a site", lead = "A site is one product: its website, its app and its servers report to the same place.";

/**
 * A site begins with the address of its website. Its name, its time zone and its currency are guessed, stand in one line below
 * and can be changed there, so that whoever is new gets to the script with one field. On a service `places` are the workspaces
 * that it can go to, and the form stands in the frame of the page.
 */
export function NewSite({ foot, places, chosen, website = "", problem, money }: { foot?: ReactNode; places?: Place[]; chosen?: string; /** The one that they wrote down before they signed up. */ website?: string; /** What is wrong with it. */ problem?: string; money: HomeMoney }) {
  // The browser knows the time zone, the server does not. Until it has said so, nothing can be sent, or the days of the site would begin at the wrong hour.
  const zone = useHydrated() ? zoneHere() : "", unit = currencyAt(zone, money);
  const [typed, setTyped] = useState(website), [open, setOpen] = useState(false), [twin, setTwin] = useState<Twin>(), [tried, setTried] = useState(false), { busy, error, setError, act } = useAct(), form = useRef<HTMLFormElement>(null), name = useRef<HTMLInputElement>(null), address = useRef<HTMLInputElement>(null), found = useRef<HTMLDivElement>(null);
  const host = hostIn(typed), wrong = tried ? error : problem, unknown = !open && wrong === NO_WEBSITE;
  useEffect(() => { if (open) name.current?.focus(); }, [open]);
  useEffect(() => { if (error === NO_WEBSITE) address.current?.focus(); }, [error]);
  // The button that was pressed is gone then. The keyboard goes on at what came in its place, and that is read out.
  useEffect(() => { if (twin) found.current?.focus(); }, [twin]);
  const send = (again?: boolean) => { const data = new FormData(form.current!); if (again) data.set("again", "yes"); setTried(true); act(() => createSite(null, data), made => setTwin(made.twin)); };
  const body = <form ref={form} className={cx(places && ui.card, ui.form)} onChange={() => { setTwin(undefined); setTried(true); setError(undefined); }} onSubmit={(event: FormEvent) => { event.preventDefault(); send(); }}>
    {places && (places.length > 1 ? <Select label="Workspace" name="workspace" placeholder="Choose" defaultValue={chosen} options={places.map(({ id, name }) => ({ value: id, label: name }))} required /> : <input type="hidden" name="workspace" value={places[0].id} />)}
    {open ? <>
      {/* With keys, or React would make the first field out of the one for the website, and what was typed there would stand in it. */}
      <Input key="name" ref={name} label="Name" name="name" defaultValue={host.slice(0, 60)} placeholder="Acme" maxLength={60} required />
      <Input label="Domains" name="hostnames" defaultValue={host} placeholder="acme.com, acme.app" description="Subdomains are included. Leave it empty to accept any domain." autoCapitalize="none" spellCheck={false} />
      <TimeZone value={zone} />
      <Input label="Currency" name="currency" defaultValue={unit} description="Payments in any other one are converted into it." maxLength={3} autoCapitalize="characters" required />
      <Input label="What is a customer called?" name="account_noun" defaultValue="account" description="Such as account, organization, workspace or venue." maxLength={24} required />
    </> : <>
      <Input key="website" ref={address} label="Your website" name="website" value={typed} onChange={event => setTyped(event.target.value)} description="For an app without one, choose Change and leave the domains empty." error={unknown ? wrong : undefined} placeholder="example.com" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} maxLength={2_000} required />
      <input type="hidden" name="timezone" value={zone} /><input type="hidden" name="currency" value={unit} />
      <div className={cx(ui.row, ui.between)}>
        <p className={cx(ui.hint, ui.grow, ui.breakAll)}>{zone ? `${host ? `Called ${host}, time zone` : "Time zone"} ${zone.replaceAll("_", " ")}, currency ${unit}, a customer is called account.` : "\u00a0"}</p>
        <Button type="button" variant="secondary" size="sm" disabled={!zone} onClick={() => setOpen(true)}>Change</Button>
      </div>
    </>}
    {wrong && !unknown && <Alert tone="danger" title={wrong} />}
    {twin ? <div ref={found} tabIndex={-1} className={ui.stack}><Alert tone="info" title={`You have a site with ${twin.host} already.`}>{twin.name === twin.host ? "" : `It is called ${twin.name}. `}A second one gets a script and numbers of its own.</Alert>
      <div className={ui.row}><LinkButton href={`/${twin.id}`} size="md">Open it</LinkButton><Button type="button" variant="secondary" loading={busy} onClick={() => send(true)}>Add another one</Button></div></div>
      : <div><Button type="submit" loading={busy} disabled={!zone}>Add site</Button></div>}
  </form>;
  if (places) return <Page narrow title={title} lead={lead}>{body}</Page>;
  return <AuthLayout><div><h1>{title}</h1><p className={ui.lead}>{lead}</p></div>{body}{foot}</AuthLayout>;
}
