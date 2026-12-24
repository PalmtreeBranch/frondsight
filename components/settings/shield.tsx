"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { countVisits, removeVisits, stopRemoving, switchShield, type WhichVisits } from "@/app/actions/exclusions";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Input } from "@/components/arc/input/input";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";

type Mode = "auto" | "on" | "off";
const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: "auto", label: "Automatic", hint: "It goes on by itself when far more visits begin than usual at this hour, nearly all of them from one place, and nobody stays. Six hours later it goes off again, or later if the rush goes on." },
  { value: "on", label: "On", hint: "It stays on until somebody switches it off." },
  { value: "off", label: "Off", hint: "Every visit counts, also in a rush of fake ones." },
];

export function ShieldSwitch({ siteId, mode, said }: { siteId: string; mode: Mode; said: string | null }) {
  const [chosen, setChosen] = useState(mode), { busy, error, act } = useAct(), toast = useToast();
  // It can go on by itself, and somebody else can turn it.
  useEffect(() => setChosen(mode), [mode]);
  return <Section id="spam" title="Spam protection" hint="Leaves out fake visits that arrive in a rush. While it is on, a visit counts as soon as somebody really looks at the page, so your visitors notice nothing.">
    <div className={ui.form}>
      {said && <Alert tone="info" title={said} />}
      <div aria-busy={busy}><SegmentedControl label="Spam protection" options={MODES} value={chosen} onValueChange={value => { if (busy || value === chosen) return; setChosen(value as Mode); act(() => switchShield(siteId, value), () => toast("Saved"), text => { setChosen(mode); toast(text); }); }} /></div>
      <p className={ui.hint}>{MODES.find(({ value }) => value === chosen)!.hint}</p>
      {error && <Alert tone="danger" title={error} />}
    </div>
  </Section>;
}

const FIELDS = [
  { key: "service", label: "Source", placeholder: "Any", description: "As it stands on the page Sources, or Direct." }, { key: "page", label: "Page", placeholder: "Any", description: "Visits that saw this page." },
  { key: "country", label: "Country", placeholder: "Any", description: "By name, or with two letters such as SE." }, { key: "host", label: "Host", placeholder: "Any", description: "The domain on which the visit began." },
] as const;
export interface Running { what: string; said: string; over: boolean; share: number | null }

/** The removal that is under way, or was the last one. One at a time goes on, whether it is about visits, events or payments. */
export function RunningRemoval({ siteId, running, stops }: { siteId: string; running: Running | null; /** Whoever may remove something may stop it. */ stops: boolean }) {
  const router = useRouter(), { busy: stopping, act } = useAct(), toast = useToast(), busy = !!running && !running.over;
  useEffect(() => { if (!busy) return; const timer = setInterval(() => router.refresh(), 3_000); return () => clearInterval(timer); }, [busy, router]);
  return running && <div className={ui.card} role="status"><div className={ui.stack}><strong>{running.what}</strong><span>{running.said}</span>
    {busy && running.share !== null && <span className={ui.track} aria-hidden="true"><i style={{ width: `${running.share * 100}%` }} /></span>}
    {/* The step that was under way still comes to its end, so the number is read once more. */}
    {busy && stops && <div><Button size="sm" variant="secondary" loading={stopping} onClick={() => act(() => stopRemoving(siteId), () => { toast("Stopped"); setTimeout(() => router.refresh(), 2_000); }, toast)}>Stop</Button></div>}</div></div>;
}

/** Visits that should never have been counted: first how many they are, then the name of the site, then they go. */
export function RemoveVisits({ siteId, name, lists, first, running, ask }: { siteId: string; name: string; lists: Record<"service" | "page" | "host", string[]>; first: Pick<WhichVisits, "from" | "to" | "service">; running: Running | null; ask?: ReactNode }) {
  const [which, setWhich] = useState<WhichVisits>({ ...first, country: "", page: "", host: "", short: false }), [found, setFound] = useState<string>(), [typed, setTyped] = useState(""), counting = useAct(), removing = useAct();
  const busy = !!running && !running.over, set = (change: Partial<WhichVisits>) => { setWhich(before => ({ ...before, ...change })); setFound(undefined); counting.setError(undefined); removing.setError(undefined); };
  return <Section id="remove" title="Remove visits" hint="Takes out fake visits, or your own tests, that were counted already.">
    <RunningRemoval siteId={siteId} running={running} stops={!ask} />
    {!busy && <form className={ui.form} onSubmit={event => { event.preventDefault(); if (found === undefined) counting.act(() => countVisits(siteId, which), ({ said }) => setFound(said)); else if (!ask) removing.act(() => removeVisits(siteId, which, typed)); }}>
      <div className={ui.fields}><Input label="From" type="datetime-local" required value={which.from} onChange={event => set({ from: event.target.value })} /><Input label="Until" type="datetime-local" required value={which.to} onChange={event => set({ to: event.target.value })} /></div>
      {[FIELDS.slice(0, 2), FIELDS.slice(2)].map((pair, i) => <div key={i} className={ui.fields}>{pair.map(({ key, label, placeholder, description }) => <Input key={key} label={label} placeholder={placeholder} description={description} value={which[key]} list={key === "country" ? undefined : `remove-${key}`} autoComplete="off" onChange={event => set({ [key]: event.target.value })} />)}</div>)}
      {(["service", "page", "host"] as const).map(key => <datalist key={key} id={`remove-${key}`}>{lists[key].map(value => <option key={value} value={value} />)}</datalist>)}
      <Checkbox label="Only visits of one page that lasted less than a second" checked={which.short} onCheckedChange={checked => set({ short: checked === true })} />
      {counting.error && <Alert tone="danger" title={counting.error} />}
      {found === undefined ? <div><Button type="submit" variant="secondary" loading={counting.busy}>Count them first</Button></div> : <>
        <Alert tone="warning" title={found}>Nothing brings them back. Payments, leads and what your server sent stay, without the visit.</Alert>
        {ask ? <p>{ask}</p> : <><Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoFocus />{removing.error && <Alert tone="danger" title={removing.error} />}
          <div><Button type="submit" variant="danger" loading={removing.busy} disabled={typed.trim() !== name}>Remove these visits</Button></div></>}</>}
    </form>}
  </Section>;
}
