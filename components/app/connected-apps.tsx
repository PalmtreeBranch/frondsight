"use client";
import { useState } from "react";
import { changeApp, disconnectApp } from "@/app/actions/apps";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import type { Right } from "@/lib/auth/roles.ts";
import { RightNames } from "../settings/keys";
import { Choice, RightTicks, SiteTicks, Ways, type SiteChoice } from "../settings/ticks";
import { SiteNames } from "../workspace/people-place";
import styles from "../workspace/people-place.module.css";
import { useAct } from "./act";
import { ConfirmButton, ConfirmDialog, useWayBack } from "./confirm";
import { useToast } from "./providers";
import { ui } from "./ui";

export interface AppRow {
  id: string; title: string; detail: string; rights: Right[]; /** Null for every site. */ sites: string[] | null; /** Their names, as far as whoever looks may know them. */ opens: string[] | null;
  /** What can be ticked for it. Only for one's own: nobody lets the app of somebody else in to more. */ change?: { rights: Right[]; sites: SiteChoice[]; all: boolean };
}
const ending = (app: AppRow) => ({ title: `Disconnect ${app.title}?`, text: "It is refused from now on. To use it again, somebody has to connect it from the app.", confirm: "Disconnect", done: "App disconnected", action: () => disconnectApp(app.id) });

/** The apps that somebody let in, each with what it may do and a way to end it. */
export function ConnectedApps({ apps }: { apps: AppRow[] }) {
  const [asking, setAsking] = useState<{ what: "change" | "end"; app: AppRow; at: number }>(), [open, setOpen] = useState(false), ask = (what: "change" | "end", app: AppRow) => { setAsking({ what, app, at: Date.now() }); setOpen(true); };
  return <>
    <div className={ui.group}>{apps.map(app => <div key={app.id} className={ui.item}>
      <div className={ui.itemText}><strong>{app.title}</strong><span className={ui.hint}><RightNames rights={app.rights} />. <SiteNames sites={app.opens} />.</span><span className={ui.hint}>{app.detail}</span></div>
      {app.change ? <DropdownMenu label="Manage" name={`Manage ${app.title}`} items={[{ label: "Change", onSelect: () => ask("change", app) }, { label: "Disconnect", destructive: true, separatorBefore: true, onSelect: () => ask("end", app) }]} /> : <ConfirmButton label={`Disconnect ${app.title}`} {...ending(app)}>Disconnect</ConfirmButton>}
    </div>)}</div>
    {asking && (asking.what === "change" ? <ChangeApp key={asking.at} app={asking.app} change={asking.app.change!} open={open} onOpenChange={setOpen} /> : <ConfirmDialog key={asking.at} {...ending(asking.app)} open={open} onOpenChange={setOpen} />)}
  </>;
}

/** The sites of an app: some, or every one there is and will be. `all` is only for somebody who is in for every site. */
export function AppSites({ sites, all, value, onChange }: { sites: SiteChoice[]; all: boolean; value: string[] | null; onChange: (value: string[] | null) => void }) {
  const [ticked, setTicked] = useState(value ?? []), ticks = <SiteTicks sites={sites} ticked={ticked} onChange={next => { setTicked(next); onChange(next); }} />;
  if (!all) return <Choice title="Which sites"><div className={ui.group}>{ticks}</div></Choice>;
  return <Choice title="Which sites"><Ways value={value ? "some" : "all"} onChange={way => onChange(way === "all" ? null : ticked)} options={[{ value: "some", label: "Only these", below: ticks }, { value: "all", label: "Every site, also new ones" }]} /></Choice>;
}
function ChangeApp({ app, change, open, onOpenChange }: { app: AppRow; change: NonNullable<AppRow["change"]>; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { busy, error, act } = useAct(), toast = useToast(), { way } = useWayBack(), [rights, setRights] = useState<Right[]>(app.rights), [sites, setSites] = useState(app.sites);
  return <Dialog open={open} onOpenChange={next => !busy && onOpenChange(next)}><DialogContent title={`Change ${app.title}`} description="It stays connected, and its next question goes by what you save." {...way}>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => changeApp(app.id, { rights, sites }), () => { onOpenChange(false); toast("App saved"); }); }}>
      <Choice title="What it may do"><div className={ui.group}><RightTicks rights={change.rights} ticked={rights} onChange={setRights} fixed="read" /></div></Choice>
      <AppSites sites={change.sites} all={change.all} value={sites} onChange={setSites} />
      <div className={styles.foot}>{error && <Alert tone="danger" title={error} />}<div className={ui.row}><Button type="submit" loading={busy}>Save</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div></div>
    </form>
  </DialogContent></Dialog>;
}
