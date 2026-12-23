"use client";
import { useEffect, useRef, useState } from "react";
import { endMyMorning, saveMyMorning, sendMyMorning } from "@/app/actions/mails";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { useHydrated } from "@/components/app/use-hydrated";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Select } from "@/components/arc/select/select";
import { SaveForm } from "@/components/settings/save-form";
import styles from "./mails.module.css";

interface Props {
  sites: { id: string; name: string; workspace?: string }[]; /** How many fit into one message. */ most: number; email: string;
  /** Why it could not go this way now. */ noMail?: string; noPhone?: string; /** This install can send to devices at all. */ pushes: boolean;
  saved?: { hour: number; timezone: string; sites: string[]; way: "mail" | "phone"; /** "tomorrow at 8:00" */ next: string; /** Why the last one did not go out, or why the next one cannot. */ problem?: string };
}
const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: `${hour}:00` }));
const place = (zone: string) => zone.replaceAll("_", " ");

/** The numbers of yesterday for one person: at what hour, about which sites, by mail or on their devices. */
export function MorningForm({ sites, most, email, noMail, noPhone, pushes, saved }: Props) {
  // The browser knows the time zone, the server does not.
  const zone = useHydrated() ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined, [dirty, setDirty] = useState(false), [said, setSaid] = useState<{ ok: boolean; text: string }>();
  const sending = useAct(), ending = useAct(), toast = useToast(), box = useRef<HTMLDivElement>(null), before = useRef(saved), chosen = saved?.sites ?? (sites.length <= most ? sites.map(site => site.id) : []);
  const fail = (text: string) => setSaid({ ok: false, text }), send = () => { setSaid(undefined); if (dirty) fail("Save your changes first. It goes out as it is saved."); else sending.act(() => sendMyMorning(), () => setSaid({ ok: true, text: saved!.way === "mail" ? `Sent to ${email}` : "Sent to your devices" }), fail); };
  // The button that switched it off is gone then, so whoever pressed it goes on at the one that switches it on.
  useEffect(() => { if (before.current && !saved) box.current?.querySelector<HTMLElement>("button[type=submit]")?.focus(); before.current = saved; }, [saved]);
  return <div ref={box}><SaveForm action={saveMyMorning} variant="secondary" submit={saved ? "Save changes" : "Switch on"} done={saved ? "Saved" : "It comes every morning from now on"} onDirty={next => { setDirty(next); setSaid(undefined); }}
    extra={saved && <><Button variant="secondary" loading={sending.busy} disabled={ending.busy} onClick={send}>Send one now</Button><Button variant="ghost" loading={ending.busy} disabled={sending.busy} onClick={() => { setSaid(undefined); ending.act(() => endMyMorning(), () => toast("No more of these in the morning"), fail); }}>Switch off</Button></>}>
    {saved && <p>It is on. The next one comes {saved.next}.</p>}
    {saved?.problem && <Alert tone="warning" title={saved.problem} />}
    <input type="hidden" name="timezone" value={zone ?? ""} />
    <div className={styles.pair}>
      <Select label="At" name="hour" options={HOURS} defaultValue={String(saved?.hour ?? 8)} onValueChange={() => setDirty(true)} />
      <Select label="Where to" name="way" defaultValue={saved?.way ?? (noMail ? "phone" : "mail")} onValueChange={() => setDirty(true)} options={[{ value: "mail", label: `By mail to ${email}`, disabled: !!noMail }, { value: "phone", label: "On your devices", disabled: !!noPhone }]} />
    </div>
    <p className={ui.hint}>{saved && saved.timezone !== zone ? `By the clock in ${place(saved.timezone)}.${zone ? ` This browser is in ${place(zone)}, and saving changes it to that.` : ""}` : `By the clock of this browser${zone ? `, in ${place(zone)}` : ""}.`}{noPhone && pushes ? " To get it on a phone, switch on messages there first." : ""}</p>
    {sites.length === 1 ? <input type="hidden" name="site" value={sites[0].id} /> : <fieldset className={styles.part}><legend>Sites</legend>
      <div className={styles.sites}>{sites.map(({ id, name, workspace }) => <Checkbox key={id} name="site" value={id} label={name} description={workspace && `In ${workspace}`} defaultChecked={chosen.includes(id)} />)}</div>
      {sites.length > most && <p className={ui.hint}>Choose {most} at most. All of them stand in one message.</p>}
    </fieldset>}
    {said && <Alert tone={said.ok ? "success" : "danger"} title={said.text} />}
  </SaveForm></div>;
}
