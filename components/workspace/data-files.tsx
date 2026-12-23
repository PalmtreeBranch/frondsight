"use client";
import { useRef, useState } from "react";
import { askDownload, erasePerson } from "@/app/actions/workspace";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { several } from "@/lib/format.ts";

export interface Place { id: string; name: string; /** What one of its customers is called. */ noun: string }

/** Hands a file to the browser, which keeps it with its other downloads. The page stays, also when there is an error in place of the file. */
export function save(href: string, name = "") { const link = document.createElement("a"); link.href = href; link.download = name; document.body.append(link); link.click(); link.remove(); }

/** Which site something is about. Nobody has to choose when there is only one. */
function useSite(sites: Place[]) {
  const [chosen, choose] = useState<string>(), site = sites.find(({ id }) => id === chosen) ?? sites[0];
  return [site, sites.length > 1 && <Select label="Site" value={site.id} onValueChange={choose} options={sites.map(({ id, name }) => ({ value: id, label: name }))} />] as const;
}

/** Everything of a site in one archive, for all of its time or for some days, and each file on its own for whoever needs only that. */
export function Downloads({ sites, files, everything }: { sites: Place[]; files: { table: string; title: string; holds: string; /** Whether the days count for it. */ days: boolean }[]; everything: string }) {
  const [site, choice] = useSite(sites), [days, setDays] = useState({ from: "", to: "" }), [asked, ask] = useState<string>(), { busy, error, act } = useAct(), toast = useToast(), some = !!(days.from || days.to);
  const get = (table: string) => { ask(table); act(() => askDownload(site.id, table, days.from, days.to), () => { save(`/api/app/${site.id}/download?${new URLSearchParams({ table, ...(some ? days : {}) })}`); toast("The download begins", "Your browser shows when it is done."); }); };
  const button = (table: string) => ({ loading: busy && asked === table, disabled: busy && asked !== table, onClick: () => get(table) }), problem = (table: string) => asked === table && error && <Alert tone="danger" title={error} />;
  const field = (name: "from" | "to", label: string) => <Input label={label} type="date" value={days[name]} onChange={event => setDays({ ...days, [name]: event.target.value })} />;
  return <div className={cx(ui.card, ui.form)}>
    {choice}<div className={ui.fields}>{field("from", "From")}{field("to", "To")}</div>
    <p className={ui.hint}>{some ? "Both days are included, in the time zone of the site. What has no date always comes whole." : "Leave the days empty to get all of it."}</p>
    {problem(everything)}
    <div className={ui.row}><Button {...button(everything)}>{some ? "Download these days" : "Download everything"}</Button><span className={ui.hint}>As one zip file. Only one download runs at a time in a workspace.</span></div>
    <details><summary className={ui.link}>Download a single file</summary><div className={ui.group}>{files.map(({ table, title, holds, days }) => <div key={table} className={ui.item}>
      <div className={ui.itemText}><strong>{title}</strong><span className={ui.hint}>{holds}{some && !days ? " Always whole." : ""}</span>{problem(table)}</div>
      <Button variant="secondary" size="sm" aria-label={`Download ${title}`} {...button(table)}>Download</Button>
    </div>)}</div></details>
  </div>;
}

type Who = "account" | "user" | "visitor";
const erasing = (kind: Who, id: string, site: Place): { title: string; description: string } => {
  if (kind === "visitor") return { title: `Erase the visitor "${id}"?`, description: `Everything that was seen of this visitor is removed from ${site.name} for good: visits, events and leads. What your server or a payment provider said about a ${site.noun} stays there. This browser counts as a stranger from now on.` };
  if (kind === "user") return { title: `Erase the person "${id}"?`, description: `Everything that is stored about this person is removed from ${site.name} for good: events, visits and leads. The ${site.noun} stays. Nothing new is recorded about this person either, also when your app or your database sends it again.` };
  return { title: `Erase the ${site.noun} "${id}"?`, description: `Everything that is stored about this ${site.noun} and the people in it is removed from ${site.name} for good: events, visits, leads, payments and subscriptions. Nothing new is recorded about them either, also when your app, your database or Stripe sends it again.` };
};

/** What is typed stays when nothing was found, because it is most often a slip. The field takes the focus back either way: for another try, or for the next one. */
export function Erase({ sites }: { sites: Place[] }) {
  const [site, choice] = useSite(sites), [kind, setKind] = useState<Who>("account"), [id, setId] = useState(""), [open, setOpen] = useState(false), [asked, ask] = useState(""), { busy, error, setError, act } = useAct(), toast = useToast(), field = useRef<HTMLInputElement>(null), { noun } = site;
  const erase = () => act(() => erasePerson(site.id, kind, asked), ({ events }) => { setOpen(false); setId(""); toast(`Erased "${asked}"`, `${several(events, "event")} went with it.`); });
  return <>
    <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); if (id.trim()) { ask(id.trim()); setOpen(true); } }}>
      {choice}
      <div className={ui.fields}>
        <Select label="Who" value={kind} onValueChange={value => setKind(value as Who)} options={[{ value: "account", label: `One ${noun} and everybody in it` }, { value: "user", label: "One person" }, { value: "visitor", label: "One visitor who agreed" }]} />
        <Input ref={field} label="Id" value={id} onChange={event => setId(event.target.value)} description={kind === "visitor" ? "The one in their browser, stored as frondsight_id." : "The one that your own app sends."} maxLength={200} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
      </div>
      <div><Button type="submit" variant="secondary">Erase</Button></div>
    </form>
    <Dialog open={open} onOpenChange={next => { if (busy) return; setOpen(next); setError(undefined); }}>
      <DialogContent {...erasing(kind, asked, site)} onCloseAutoFocus={event => { event.preventDefault(); field.current?.focus(); }}>
        <div className={ui.form}>{error && <Alert tone="danger" title={error} />}
          <div className={ui.row}><Button variant="danger" loading={busy} onClick={erase}>Erase for good</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
