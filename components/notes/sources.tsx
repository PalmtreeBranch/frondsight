"use client";
import { useState } from "react";
import { addNoteSource, changeNoteSource, lookAtFeed, lookForWords, removeNoteSource, showConnection } from "@/app/actions/notes";
import { useAct } from "@/components/app/act";
import { ConfirmButton, ConfirmDialog } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { useRefresh } from "@/components/app/use-refresh";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { several } from "@/lib/format.ts";
import type { Preview, Settings, SourceView } from "@/lib/notes/sources.ts";
import { SOURCES, type SourceKind } from "@/lib/notes/types.ts";
import styles from "./notes.module.css";

export interface SourceItem extends SourceView { /** How it is doing, in words. */ said: string }
interface Connection { address: string; secret: string | null }
const ABOUT: Record<SourceKind, string> = {
  github: "Releases and commits of a project. Gitea and Forgejo work the same way.", gitlab: "Releases and commits of a project.", feed: "New entries of an RSS, Atom or JSON feed: your changelog, a blog, a channel on YouTube.",
  hackernews: "Posts and comments that link to your site or name your product.", bluesky: "Posts that link to your site or name your product.", posts: "Whatever can call an address, such as IFTTT, F5Bot, Syften or a script of yours.",
};
const isCode = (kind: SourceKind) => kind === "github" || kind === "gitlab", isWatch = (kind: SourceKind): kind is "hackernews" | "bluesky" => kind === "hackernews" || kind === "bluesky", sends = (kind: SourceKind) => isCode(kind) || kind === "posts";

/** What it brings along, for a new source and for one that is there. */
function Choices({ siteId, kind, domain, source, onSave, save, busy, error, onCancel }: { siteId: string; kind: SourceKind; domain: string; source?: SourceItem; onSave: (settings: Settings) => void; save: string; busy: boolean; error?: string; onCancel?: () => void }) {
  const was = source?.settings ?? {}, look = useAct(), [flags, setFlags] = useState({ releases: was.releases ?? true, commits: was.commits ?? true, deployments: was.deployments ?? false }), [only, setOnly] = useState(was.only?.join(", ") ?? ""), [plain, setPlain] = useState(!!was.plain);
  const [url, setUrl] = useState(was.url ?? ""), [as, setAs] = useState<"release" | "mention">(was.as ?? "release"), [words, setWords] = useState(was.words?.join(", ") ?? ""), [without, setWithout] = useState(was.without?.join(", ") ?? "");
  const [seen, setSeen] = useState<{ title: string; entries: { title: string; at: string | null }[] }>(), [found, setFound] = useState<{ found: Preview[]; silent: string[] }>(), date = (at: string | null) => (at ? at.slice(0, 10) : "No date");
  const given = (): Settings => (isCode(kind) ? { ...flags, only: only.split(","), ...(kind === "gitlab" ? { plain } : {}) } : kind === "feed" ? { url, as } : isWatch(kind) ? { words: words.split(","), without: without.split(",") } : {});
  return <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); onSave(given()); }}>
    {isCode(kind) && <><Checkbox label="Releases" checked={flags.releases} onCheckedChange={on => setFlags(now => ({ ...now, releases: on === true }))} /><Checkbox label="Commits on the main branch" checked={flags.commits} onCheckedChange={on => setFlags(now => ({ ...now, commits: on === true }))} />
      {flags.commits && <Input label="Only commits that begin with" value={only} onChange={event => setOnly(event.target.value)} placeholder="feat, fix" description="Leave it empty for all of them." autoComplete="off" />}
      <Checkbox label="Deployments" checked={flags.deployments} onCheckedChange={on => setFlags(now => ({ ...now, deployments: on === true }))} />
      {kind === "gitlab" && <Checkbox label="My GitLab is older than version 19" description="It signs nothing, so it gets a secret from here." checked={plain} onCheckedChange={on => setPlain(on === true)} />}</>}
    {kind === "feed" && <><Input label="Address of the feed, or of a page that has one" value={url} disabled={!!source} onChange={event => { setUrl(event.target.value); setSeen(undefined); }} placeholder="https://example.com/changelog" inputMode="url" autoComplete="off" required />
      {seen && <div className={ui.hint}><strong>{seen.title || "This feed"}</strong>{seen.entries.length ? <ul className={ui.bullets}>{seen.entries.map((entry, i) => <li key={i}>{date(entry.at)}: {entry.title || "No title"}</li>)}</ul> : " has no entries yet."}</div>}
      <Select label="Its entries are" value={as} onValueChange={next => setAs(next === "mention" ? "mention" : "release")} options={[{ value: "release", label: "Releases and news of ours" }, { value: "mention", label: "Mentions by others" }]} /></>}
    {isWatch(kind) && <><p className={ui.hint}>Looks for links to {domain}. Every hour your domain and the words below are sent to the search of {SOURCES[kind]}.</p>
      <Input label="More words to look for" value={words} onChange={event => setWords(event.target.value)} placeholder="Acme Analytics" description="Up to three, with commas between them. The name of a product or a company, never of a person." autoComplete="off" />
      <Input label="Leave out posts with these words" value={without} onChange={event => setWithout(event.target.value)} autoComplete="off" />
      {found && (found.found.length ? <div className={ui.hint}>{several(found.found.length, "post")} in the last 30 days.<ul className={ui.bullets}>{found.found.slice(0, 10).map(({ link, at, text }) => <li key={link}>{date(at)}: <a className={ui.link} href={link} target="_blank" rel="noreferrer">“{text || link}”</a></li>)}</ul></div> : <p className={ui.hint}>{found.silent.length ? `${SOURCES[kind]} gave no answer. Try again in a moment.` : "Nothing in the last 30 days."}</p>)}</>}
    {kind === "posts" && <p className={ui.hint}>It gets an address and a key of its own. A message can be a link, a text, or both.</p>}
    {(error || look.error) && <Alert tone="danger" title={error || look.error!} />}
    <div className={ui.row}><Button type="submit" loading={busy}>{save}</Button>
      {kind === "feed" && !source && <Button variant="secondary" loading={look.busy} disabled={!url.trim() || busy} onClick={() => look.act(() => lookAtFeed(siteId, url), setSeen)}>Show the latest</Button>}
      {isWatch(kind) && <Button variant="secondary" loading={look.busy} disabled={busy} onClick={() => look.act(() => lookForWords(siteId, kind, words, without), setFound)}>Show the last 30 days</Button>}
      {onCancel && <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}</div>
  </form>;
}

/** What to do over there. The names of buttons are those of GitHub, GitLab and IFTTT. */
function steps(kind: SourceKind, { deployments, plain }: Settings, domain: string): string[] {
  if (kind === "github") return ["At GitHub, open the repository, then Settings, Webhooks and Add webhook.", "Payload URL is the address below, Secret is the secret below, and Content type is application/json.", `Choose “Let me select individual events” and tick Pushes${deployments ? ", Releases and Deployment statuses" : " and Releases"}. Active stays on.`, "Click Add webhook. GitHub says hello at once, and the name of the repository appears here."];
  if (kind === "gitlab") return ["At GitLab, open the project, then Settings, Webhooks and Add new webhook. URL is the address below.", plain ? "Secret token is the secret below." : "Click Generate signing token, copy it and save it here. GitLab shows it once.", `Tick Push events${deployments ? ", Releases events and Deployment events" : " and Releases events"}, click Add webhook, and then Test.`];
  return [`For posts on X with IFTTT: a new Applet, If X, New tweet from search, and search for ${domain}.`, "Then Webhooks, Make a web request. URL is the address below, Method is POST, Content Type is application/json.", "Body is {\"link\":\"{{LinkToTweet}}\"}. IFTTT counts every run, and its free plan allows only some of them each month.", "F5Bot, Syften, KWatch, Octolens and AyeWatch can send to the address as they are."];
}
function Connect({ siteId, source, domain, connection }: { siteId: string; source: SourceItem; domain: string; connection: Connection }) {
  const { busy, error, act } = useAct(), toast = useToast(), { kind, settings } = source, rows = [["Address", connection.address], ...(connection.secret && kind !== "posts" ? [["Secret", connection.secret]] : [])];
  return <div className={cx(ui.stack, ui.panel)}>
    <ol className={ui.numbered}>{steps(kind, settings, domain).map(step => <li key={step}>{step}</li>)}</ol>
    {rows.map(([label, value]) => <div key={label}><span className={ui.hint}>{label}</span><div className={ui.address}><span>{value}</span><CopyButton value={value} label="Copy" variant="plain" /></div></div>)}
    {kind === "posts" && <p className={ui.hint}>The address holds a key, so keep it to yourselves.</p>}
    {kind === "gitlab" && !settings.plain && <form className={ui.form} onSubmit={event => { event.preventDefault(); const form = event.currentTarget, token = String(new FormData(form).get("token") ?? ""); act(() => changeNoteSource(siteId, source.id, { token }), () => { toast("Saved"); form.reset(); }); }}>
      <PasswordField label="Signing token" name="token" autoComplete="off" description={source.ready ? "One is saved. A new one takes its place." : "It is stored encrypted, and not shown again."} required />{error && <Alert tone="danger" title={error} />}<div className={ui.row}><Button type="submit" variant="secondary" loading={busy}>Save token</Button></div></form>}
    {!!connection.secret && <div className={ui.row}><ConfirmButton title="Make a new secret?" text="What is sent with the old one is turned away from now on, so change it over there as well." confirm="Make a new secret" done="Copy the new one" action={() => showConnection(siteId, source.id, true)}>New secret</ConfirmButton></div>}
  </div>;
}

const BETA_SOURCES = new Set<SourceKind>(["github", "gitlab", "hackernews", "bluesky"]);

function Card({ siteId, source, domain, editable, begins }: { siteId: string; source: SourceItem; domain: string; editable: boolean; /** What it needs over there, right after it was added. */ begins?: Connection | null }) {
  const { busy, error, act } = useAct(), toast = useToast(), [connection, setConnection] = useState<Connection | null>(begins ?? null), [changing, setChanging] = useState(false), [leaving, setLeaving] = useState<"keep" | "all" | null>(null), { id, kind, name, enabled } = source;
  useRefresh(connection && !source.askedAt ? 5_000 : null);
  const toggle = () => (connection ? setConnection(null) : act(() => showConnection(siteId, id), ({ connection }) => setConnection(connection)));
  return <div>
    <div className={cx(ui.item, styles.item)}><div className={ui.itemText}><span className={ui.row}><strong className={ui.breakAll}>{name === SOURCES[kind] ? name : `${SOURCES[kind]}: ${name}`}</strong>{BETA_SOURCES.has(kind) && <Badge tone="info" size="sm">Beta</Badge>}{!enabled ? <Badge>Off</Badge> : source.error ? <Badge tone="danger">Not working</Badge> : !source.ready ? <Badge tone="warning">Needs its token</Badge> : null}</span><span className={ui.hint}>{source.said}</span></div>
      {editable && <div className={ui.itemActions}>{sends(kind) && <Button size="sm" variant="secondary" loading={busy} aria-expanded={!!connection} onClick={toggle}>{connection ? "Close" : "How to connect"}</Button>}
        <DropdownMenu label="More" name={`More for ${name}`} items={[...(kind === "posts" ? [] : [{ label: "Change", onSelect: () => setChanging(true) }]), { label: enabled ? "Turn off" : "Turn on", onSelect: () => act(() => changeNoteSource(siteId, id, { enabled: !enabled }), () => toast(enabled ? `${name} is off` : `${name} is on`)) }, { label: "Remove", destructive: true, separatorBefore: true, onSelect: () => setLeaving("keep") }, ...(source.notes ? [{ label: `Remove with ${several(source.notes, "note")}`, destructive: true, onSelect: () => setLeaving("all") }] : [])]} /></div>}</div>
    {error && <Alert tone="danger" title={error} />}
    {changing && <div className={ui.panel}><Choices siteId={siteId} kind={kind} domain={domain} source={source} busy={busy} save="Save" onCancel={() => setChanging(false)} onSave={settings => act(() => changeNoteSource(siteId, id, settings), () => { toast("Saved"); setChanging(false); })} /></div>}
    {connection && <Connect siteId={siteId} source={source} domain={domain} connection={connection} />}
    <ConfirmDialog open={leaving !== null} onOpenChange={open => { if (!open) setLeaving(null); }} title={`Remove ${name}?`} text={leaving === "all" ? "Its notes go from the charts too. What people wrote stays." : source.notes ? "Nothing new comes in. The notes that are there stay." : "Nothing new comes in."} confirm="Remove" done={`${name} is removed`} action={() => removeNoteSource(siteId, id, leaving === "all")} />
  </div>;
}

/** Where notes come from by themselves. */
export function NoteSources({ siteId, sources, domain, editable }: { siteId: string; sources: SourceItem[]; /** The address of the site, as posts write it. */ domain: string; editable: boolean }) {
  const { busy, error, setError, act } = useAct(), toast = useToast(), [kind, setKind] = useState<SourceKind | "">(""), [fresh, setFresh] = useState<{ id: string; connection: Connection | null }>();
  const single: SourceKind[] = sources.map(source => source.kind).filter(there => isWatch(there) || there === "posts"), open = (Object.keys(SOURCES) as SourceKind[]).filter(one => !single.includes(one));
  return <div className={ui.stack}>
    {sources.length > 0 && <div className={ui.group}>{sources.map(source => <Card key={source.id} siteId={siteId} source={source} domain={domain} editable={editable} begins={fresh?.id === source.id ? fresh.connection : null} />)}</div>}
    {editable && <><Select label={sources.length ? "Add another one" : "Add one"} placeholder="Choose where notes come from" value={kind} onValueChange={next => { setKind(next as SourceKind); setError(undefined); }} options={open.map(value => ({ value, label: BETA_SOURCES.has(value) ? `${SOURCES[value]} (Beta)` : SOURCES[value] }))} description={kind ? ABOUT[kind] : undefined} />
      {kind && <Choices key={kind} siteId={siteId} kind={kind} domain={domain} busy={busy} error={error} save={sends(kind) ? "Get the address" : kind === "feed" ? "Follow" : "Switch on"} onCancel={() => setKind("")} onSave={settings => act(() => addNoteSource(siteId, kind, settings), ({ id, connection }) => { setFresh({ id, connection }); setKind(""); if (!connection) toast(`${SOURCES[kind]} is on`, "The first look takes a minute."); })} />}</>}
  </div>;
}
