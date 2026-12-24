"use client";
import { useRouter } from "next/navigation";
import { useState, type CSSProperties, type ReactNode } from "react";
import { aimAtEvent, hideEvent, renameEvent } from "@/app/actions/event";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { Textarea } from "@/components/arc/textarea/textarea";
import { COLORS, IN_ORDER, isColor, paint } from "@/lib/colors.ts";
import type { EventName } from "@/lib/event-names.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { useAct } from "./act";
import { useWayBack } from "./confirm";
import { DeleteEvents } from "./event/delete";
import { useToast } from "./providers";
import { ui } from "./ui";
import styles from "./event-lines.module.css";

/** Everything that can be done with an event. Without the right to change something, only the ways to other reports are there. */
export function EventActions({ siteId, event, ways, manages, aimed, remove }: { siteId: string; event: EventName; /** Links to other reports, with what each is called. */ ways: { label: string; href: string }[]; manages: boolean; /** The overview begins with it already. */ aimed: boolean; /** The days that are looked at, when it can be deleted at all, and whom to ask for whoever may not. */ remove?: { days: { from: string; to: string }; ask?: ReactNode } }) {
  const [naming, setNaming] = useState(false), [deleting, setDeleting] = useState(false), { way } = useWayBack(), router = useRouter(), { busy, error, setError, act } = useAct(), toast = useToast(), { name, title, note, color, hidden } = event;
  return <>
    <DropdownMenu label="Actions" items={[
      ...ways.map(({ label, href }) => ({ label, onSelect: () => router.push(href) })),
      ...(manages ? [
        { label: aimed ? "This is the main figure of the overview" : "Make it the main figure", disabled: aimed, separatorBefore: true, onSelect: () => act(() => aimAtEvent(siteId, name), () => toast("The overview begins with this event now"), toast) },
        { label: "Rename", onSelect: () => { setError(undefined); setNaming(true); } },
        { label: hidden ? "Show in lists again" : "Hide", onSelect: () => act(() => hideEvent(siteId, name, !hidden), () => (hidden ? toast("Back in the lists and menus") : toast("Hidden", "It is still counted, and funnels, alerts and filters go on with it.")), toast) },
        ...(remove ? [{ label: "Delete", separatorBefore: true, onSelect: () => setDeleting(true) }] : []),
      ] : []),
    ]} />
    {remove && <DeleteEvents siteId={siteId} name={name} {...remove} open={deleting} onOpenChange={setDeleting} way={way} />}
    <Dialog open={naming} onOpenChange={next => { setNaming(next); setError(undefined); }}>
      <DialogContent title="Rename this event" description="Everybody who can open this site sees it by this name. What your site sends stays the same." {...way}
        onOpenAutoFocus={event => { way.onOpenAutoFocus(); event.preventDefault(); (event.currentTarget as HTMLElement).querySelector("input")?.focus(); }}>
        <form className={ui.form} onSubmit={submitted => {
          submitted.preventDefault();
          const form = new FormData(submitted.currentTarget), picked = form.get("color");
          act(() => renameEvent(siteId, name, { title: String(form.get("title") ?? ""), note: String(form.get("note") ?? ""), color: isColor(picked) ? picked : null }), () => { setNaming(false); toast("Saved"); });
        }}>
          <Input label="Name" name="title" defaultValue={title ?? ""} maxLength={80} placeholder={humanEvent(name)} description={`Leave it empty to go back to "${humanEvent(name)}".`} autoComplete="off" />
          <Textarea label="Note" name="note" defaultValue={note ?? ""} maxLength={300} rows={3} description="When it is sent, or what it stands for. It is shown on the page of the event." />
          <fieldset className={styles.colors}><legend>Colour in charts</legend><div>
            <label><input type="radio" name="color" value="" defaultChecked={!color} /><i aria-hidden="true" />Automatic</label>
            {IN_ORDER.map(key => <label key={key}><input type="radio" name="color" value={key} defaultChecked={color === key} /><i style={{ "--mine": paint(key) } as CSSProperties} aria-hidden="true" />{COLORS[key]}</label>)}
          </div></fieldset>
          {error && <Alert tone="danger" title={error} />}
          <div className={ui.row}><Button type="submit" loading={busy}>Save</Button><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose></div>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}

/** Brings an event back that was hidden, from the list of those. */
export function ShowEvent({ siteId, name, title }: { siteId: string; name: string; title: string }) {
  const { busy, act } = useAct(), toast = useToast();
  return <Button variant="secondary" size="sm" loading={busy} aria-label={`Show ${title} again`} onClick={() => act(() => hideEvent(siteId, name, false), () => toast("Back in the lists and menus"), toast)}>Show again</Button>;
}
