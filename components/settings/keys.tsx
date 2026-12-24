"use client";
import { useState, type ReactNode } from "react";
import { changeKey, makeKey, renewKey, revokeKey, takeOverKey } from "@/app/actions/keys";
import { useAct } from "@/components/app/act";
import { ConfirmDialog, useWayBack } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import type { Ends, OldFor } from "@/lib/auth/making.ts";
import { calledRights, FOR_ALL, forKeys, KEY_SETS, RIGHTS, setOf, withOthers, type Right } from "@/lib/auth/roles.ts";
import { several } from "@/lib/format.ts";
import { SiteNames } from "../workspace/people-place";
import styles from "../workspace/people-place.module.css";
import { Choice, RightTicks, SiteTicks, Ways, type SiteChoice } from "./ticks";

export interface KeyRow {
  id: string; name: string; prefix: string; rights: Right[]; /** Null for every site. */ sites: string[] | null; /** Their names, as far as whoever looks may know them. */ opens: string[] | null;
  /** Null when nobody knows. */ by: string | null; mine: boolean; made: string; used: string; uses: number; ends: string | null; over: boolean; old: string | null; below: number; idle: boolean;
}
/** Where keys are made: the workspace, what whoever looks may do there, and the site whose settings are open. */
export interface KeyPlace { workspace: string; site?: string; may: Right[]; all: boolean; sites: SiteChoice[]; origin: string; /** Whether they look after the keys of others. */ keeps: boolean }

type Set = keyof typeof KEY_SETS;
interface Draft { name: string; set: Set | "own"; own: Right[]; where: "this" | "some" | "all"; ticked: string[]; ends: string; day: string }
const ENDS = [{ value: "never", label: "Never" }, { value: "30", label: "In 30 days" }, { value: "90", label: "In 90 days" }, { value: "365", label: "In a year" }, { value: "day", label: "On a day" }];
const SAID: Record<string, string> = { erase: "Erasing a person", send: "Sending events", bots: "Sending visits of bots", spend: "Sending ad costs", notes: "Writing notes", manage: "Changing settings", keys: "Managing keys" };

/** What of a ready set this person can give, and for these sites. */
const givable = (rights: readonly Right[], place: KeyPlace, all: boolean) => forKeys(rights).filter(right => place.may.includes(right) && (all || !FOR_ALL.includes(right)));
const rightsIn = (draft: Draft, place: KeyPlace) => givable(draft.set === "own" ? withOthers(draft.own) : KEY_SETS[draft.set].rights, place, draft.where === "all");
const sitesIn = (draft: Draft, place: KeyPlace) => (draft.where === "all" ? null : draft.where === "this" ? [place.site!] : draft.ticked);
const endsIn = ({ ends, day }: Draft): Ends | undefined => (ends === "keep" ? undefined : ends === "never" ? null : ends === "day" ? day : Number(ends));

/** The fields of a key, the same for a new one and for one that is changed. */
function Fields({ draft, set, place, before }: { draft: Draft; set: (next: Draft) => void; place: KeyPlace; before?: KeyRow }) {
  const all = draft.where === "all", can = (key: Set) => givable(KEY_SETS[key].rights, place, true).length,
    // For somebody who only reads, everything is the same as reading.
    sets = (Object.keys(KEY_SETS) as Set[]).filter(key => can(key) && (key !== "everything" || can(key) > can("read"))), own = forKeys(Object.keys(RIGHTS) as Right[]).filter(right => place.may.includes(right) || before?.rights.includes(right));
  const missing = (key: Set) => forKeys(KEY_SETS[key].rights).filter(right => !place.may.includes(right));
  return <>
    <Input label="Name" description="What is it for?" value={draft.name} onChange={event => set({ ...draft, name: event.target.value })} placeholder="Monthly report" maxLength={60} required autoFocus={!before} />
    {/* Before the long list, or nobody would see that there is more below it. */}
    <Choice title="Sites"><Ways value={draft.where} onChange={where => set({ ...draft, where })} options={[
      ...(place.site ? [{ value: "this" as const, label: "This site" }] : []),
      ...(place.sites.length > 1 || !place.site ? [{ value: "some" as const, label: "Only these", below: <SiteTicks sites={place.sites} ticked={draft.ticked} onChange={ticked => set({ ...draft, ticked })} /> }] : []),
      ...(place.all ? [{ value: "all" as const, label: "All sites, also new ones" }] : []),
    ]} /></Choice>
    <Choice title="What it may do"><Ways value={draft.set} onChange={value => set({ ...draft, set: value, own: value === "own" && draft.set !== "own" ? rightsIn(draft, place) : draft.own })} options={[
      ...sets.map(key => { const lacks = missing(key), rights = givable(KEY_SETS[key].rights, place, all);
        return { value: key as Set | "own", label: KEY_SETS[key].label, hint: <>{KEY_SETS[key].hint}{draft.set === key && rights.length > 1 && <> It can: {rights.map(right => RIGHTS[right].label.toLowerCase()).join(", ")}.</>}{lacks.length > 0 && key !== "everything" && ` ${SAID[lacks[0]] ?? RIGHTS[lacks[0]].label} is not in it, because only an admin may do that.`}</> }; }),
      { value: "own", label: "Choose yourself", hint: "Tick each thing.", below: <RightTicks rights={own} ticked={withOthers(draft.own)} onChange={next => set({ ...draft, own: next })} barred={all ? {} : Object.fromEntries(FOR_ALL.map(right => [right, "Only a key for all sites can do this."]))} /> },
    ]} /></Choice>
    <div className={ui.row} style={{ alignItems: "end" }}>
      <div className={ui.grow}><Select label="Ends" value={draft.ends} onValueChange={ends => set({ ...draft, ends })} options={[...(before?.ends ? [{ value: "keep", label: `${before.over ? "Ended" : "Ends"} ${before.ends}` }] : []), ...ENDS]} /></div>
      {draft.ends === "day" && <div className={ui.grow}><Input label="The last day" type="date" value={draft.day} onChange={event => set({ ...draft, day: event.target.value })} required /></div>}
    </div>
  </>;
}

/** A key that was just made, with what to do with it. It is the only time that anybody sees it. */
function Shown({ secret, rights, sites, origin }: { secret: string; rights: readonly Right[]; sites: string[] | null; origin: string }) {
  const site = sites?.length === 1 ? "" : sites?.[0] ?? "your-site-id", which = site && `site=${site}`, reads = rights.includes("read");
  const curl = (path: string, body?: string) => `curl "${origin}/api/v1/${path}" \\\n  -H "Authorization: Bearer ${secret}"${body ? ` \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'` : ""}`, at = (path: string) => (which ? `${path}${path.includes("?") ? "&" : "?"}${which}` : path);
  return <>
    <Alert tone="success" title="Copy the key now">It is not shown again.</Alert>
    <CodeBlock language="text" filename="Key" code={secret} />
    {rights.includes("send") && <CodeBlock language="bash" filename=".env of your server" code={`FRONDSIGHT_URL=${origin}\nFRONDSIGHT_WRITE_KEY=${secret}`} />}
    {reads && <CodeBlock language="bash" filename="Ask for a report" code={curl(at("reports/get_overview?range=7d"))} />}
    {reads && <CodeBlock language="bash" filename="Connect Claude Code" code={`claude mcp add --transport http frondsight ${origin}/api/mcp --header "Authorization: Bearer ${secret}"`} />}
    {!reads && !rights.includes("send") && rights.includes("notes") && <CodeBlock language="bash" filename="Write a note" code={curl(at("notes"), '{"text":"Version 2.4","kind":"release","key":"v2.4"}')} />}
    {which && <p className={ui.hint}>It opens several sites, so each request says which one is meant, with <span className={ui.code}>?site=</span> and the id or the domain.</p>}
    {/* In a new tab, because the key is gone with this page. */}
    <p className={ui.hint}><a className={ui.link} href="/docs/api" target="_blank" rel="noreferrer">{reads ? "How to ask for reports" : "What it can send, with examples"}</a></p>
  </>;
}
const Foot = ({ error, children }: { error?: string; children: ReactNode }) => <div className={styles.foot}>{error && <Alert tone="danger" title={error} />}<div className={ui.row}>{children}</div></div>;

/** The dialog for a new key. Any page can open it with a set chosen. */
export function NewKey({ place, set = "read", name = "", variant = "primary", children = "New key" }: { place: KeyPlace; set?: Set; name?: string; variant?: "primary" | "secondary"; children?: ReactNode }) {
  const [open, setOpen] = useState(false), [made, setMade] = useState<{ secret: string; rights: Right[]; sites: string[] | null }>(), { busy, error, setError, act } = useAct();
  const fresh = (): Draft => ({ name, set: givable(KEY_SETS[set].rights, place, true).length ? set : "read", own: [], where: place.site ? "this" : place.all ? "all" : "some", ticked: place.sites.length === 1 ? [place.sites[0].id] : [], ends: "never", day: "" }), [draft, setDraft] = useState(fresh);
  const rights = rightsIn(draft, place), sites = sitesIn(draft, place);
  return <Dialog open={open} onOpenChange={next => { if (busy) return; setOpen(next); setError(undefined); if (next) { setDraft(fresh()); setMade(undefined); } }}>
    <DialogTrigger asChild><Button variant={variant}>{children}</Button></DialogTrigger>
    {/* A click beside the dialog must not take the only copy of a key away. */}
    <DialogContent title={made ? "Your new key" : "New key"} description={made ? undefined : "A key lets a script or a server read and send for you. It never does more than you may do yourself."} onPointerDownOutside={made ? event => event.preventDefault() : undefined}>
      {made ? <div className={ui.form}><Shown {...made} origin={place.origin} /><div className={ui.row}><DialogClose asChild><Button>I have copied it</Button></DialogClose></div></div>
        : <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => makeKey(place.workspace, { name: draft.name, rights, sites, ends: endsIn(draft) ?? null }), ({ key }) => setMade({ secret: key, rights, sites })); }}>
          <Fields draft={draft} set={next => { setDraft(next); setError(undefined); }} place={place} />
          <Foot error={error}><Button type="submit" loading={busy}>Make key</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></Foot>
        </form>}
    </DialogContent>
  </Dialog>;
}

interface Asked { row: KeyRow; place: KeyPlace; open: boolean; onOpenChange: (open: boolean) => void }
function ChangeDialog({ row, place, open, onOpenChange }: Asked) {
  const { busy, error, setError, act } = useAct(), toast = useToast(), { way } = useWayBack(), known = setOf(row.rights), only = row.sites?.length === 1 && row.sites[0] === place.site;
  const [draft, setDraft] = useState<Draft>({ name: row.name, set: known ?? "own", own: row.rights, where: !row.sites ? "all" : only ? "this" : "some", ticked: row.sites ?? [], ends: row.ends ? "keep" : "never", day: "" });
  // A key can have what whoever changes it may not do. It keeps that for as long as nobody touches it.
  const same = draft.set === (known ?? "own") && draft.own.length === row.rights.length && draft.own.every(right => row.rights.includes(right)), rights = same ? row.rights : rightsIn(draft, place), ends = endsIn(draft);
  return <Dialog open={open} onOpenChange={next => !busy && onOpenChange(next)}><DialogContent title={`Change “${row.name}”`} description={`The secret stays the same, and the next request goes by what you save.${row.below ? ` ${several(row.below, "key")} that ${row.below === 1 ? "was" : "were"} made with it ${row.below === 1 ? "stays" : "stay"} as ${row.below === 1 ? "it is" : "they are"}.` : ""}`} {...way}>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => changeKey(place.workspace, row.id, { name: draft.name, rights, sites: sitesIn(draft, place), ...(ends === undefined ? {} : { ends }) }), () => { onOpenChange(false); toast("Key saved"); }); }}>
      <Fields draft={draft} set={next => { setDraft(next); setError(undefined); }} place={place} before={row} />
      <Foot error={error}><Button type="submit" loading={busy}>Save</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></Foot>
    </form>
  </DialogContent></Dialog>;
}
function RenewDialog({ row, place, open, onOpenChange }: Asked) {
  const { busy, error, act } = useAct(), { way } = useWayBack(), [old, setOld] = useState<OldFor>("day"), [secret, setSecret] = useState<string>();
  return <Dialog open={open} onOpenChange={next => !busy && onOpenChange(next)}><DialogContent title={secret ? "The new secret" : `Renew “${row.name}”`} description={secret ? undefined : "The key gets a new secret, and keeps its name, its sites and what it may do."} onPointerDownOutside={secret ? event => event.preventDefault() : undefined} {...way}>
    {secret ? <div className={ui.form}><Shown secret={secret} rights={row.rights} sites={row.sites} origin={place.origin} /><div className={ui.row}><DialogClose asChild><Button>I have copied it</Button></DialogClose></div></div>
      : <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => renewKey(place.workspace, row.id, old), ({ key }) => setSecret(key)); }}>
        <Choice title="The old one goes on working"><Ways value={old} onChange={setOld} options={[{ value: "now", label: "Not at all", hint: "Whatever uses it is refused at once. Choose this when somebody else may know it." }, { value: "day", label: "For a day", hint: "Until then both work, so nothing stands still while you put the new one in place." }, { value: "week", label: "For a week" }]} /></Choice>
        {row.old && <Alert tone="warning" title="It was renewed a short time ago">The secret from before that works until {row.old}. When you renew again, it ends at once.</Alert>}
        <Foot error={error}><Button type="submit" loading={busy}>Renew</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></Foot>
      </form>}
  </DialogContent></Dialog>;
}

type Act = "change" | "renew" | "revoke" | "take";
/** The keys that somebody may see, each with what it does and what can be done about it. */
export function Keys({ rows, place }: { rows: KeyRow[]; place: KeyPlace }) {
  const [asking, setAsking] = useState<{ what: Act; row: KeyRow; at: number }>(), [open, setOpen] = useState(false);
  const ask = (what: Act, row: KeyRow) => { setAsking({ what, row, at: Date.now() }); setOpen(true); };
  if (!rows.length) return <p className={ui.muted}>No keys yet. A key lets a script or a server read and send for you.</p>;
  const question = asking && { row: asking.row, place, open, onOpenChange: setOpen };
  const revoke = (row: KeyRow) => ({ title: `Revoke “${row.name}”?`, text: `Whatever uses it is refused from now on. This cannot be undone.${row.below ? ` ${several(row.below, "key")} that ${row.below === 1 ? "was" : "were"} made with it ${row.below === 1 ? "ends" : "end"} too.` : ""}`, confirm: "Revoke key", done: "Key revoked", action: () => revokeKey(place.workspace, row.id) });
  const take = (row: KeyRow) => ({ title: `Take over “${row.name}”?`, text: "It stands in your name then, and works for as long as you may do what it does. Its secret stays, and it can do no more than before.", confirm: "Take it over", done: "The key is yours", action: () => takeOverKey(place.workspace, row.id) });
  return <div className={ui.stack}>
    <div className={ui.group}>{rows.map(row => <div key={row.id} className={ui.item}>
      <div className={ui.itemText}><div className={styles.who}><strong>{row.name}</strong>{(row.over || row.idle) && <span>{row.over ? <Badge size="sm" tone="warning">Ended {row.ends}</Badge> : <Badge size="sm" tone="warning">Opens nothing</Badge>}</span>}</div>
        <span className={ui.hint}><span className={ui.code}>{row.prefix}…</span> <RightNames rights={row.rights} />. <SiteNames sites={row.opens} />.</span>
        <span className={ui.hint}>{row.by === null ? "Nobody knows who made it" : `${row.mine ? "You made it" : `Made by ${row.by}`}`}, {row.made}. {row.uses || row.used !== "Never" ? `Last used ${row.used.toLowerCase()}${row.uses ? `, ${several(row.uses, "time")} in all` : ""}` : "Never used"}.{row.ends && !row.over && ` Ends ${row.ends}.`}{row.old && ` The secret from before works until ${row.old}.`}{row.idle && row.by !== null && " Whoever made it may no longer do this."}</span></div>
      <div className={ui.itemActions}>{row.by === null && <Button variant="secondary" size="sm" onClick={() => ask("take", row)}>Take it over</Button>}
        <DropdownMenu label="Manage" name={`Manage ${row.name}`} items={[
          ...(row.by === null ? [] : [{ label: "Change", onSelect: () => ask("change", row) }]), { label: "Renew", onSelect: () => ask("renew", row) },
          ...(row.by !== null && !row.mine && place.keeps ? [{ label: "Take it over", onSelect: () => ask("take", row) }] : []),
          { label: "Revoke", destructive: true, separatorBefore: true, onSelect: () => ask("revoke", row) },
        ]} /></div>
    </div>)}</div>
    {question && (asking.what === "change" ? <ChangeDialog key={asking.at} {...question} /> : asking.what === "renew" ? <RenewDialog key={asking.at} {...question} /> : <ConfirmDialog key={asking.at} {...(asking.what === "take" ? take : revoke)(asking.row)} open={open} onOpenChange={setOpen} />)}
  </div>;
}
/** The name of a ready set, or how many rights there are, with all of them one step away. */
export function RightNames({ rights }: { rights: Right[] }) {
  return rights.length < 2 ? <>{calledRights(rights)}</> : <Tooltip content={rights.map(right => RIGHTS[right].label).join(", ")}><span tabIndex={0} className={styles.more}>{calledRights(rights)}</span></Tooltip>;
}
