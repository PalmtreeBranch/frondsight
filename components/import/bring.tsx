"use client";
import { useRef, useState, type ReactNode } from "react";
import { beginUpload, finishUpload, lookAtTool, readTool } from "@/app/actions/imports";
import { useAct } from "@/components/app/act";
import { LinkButton } from "@/components/app/link-button";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { Textarea } from "@/components/arc/textarea/textarea";
import { count, several } from "@/lib/format.ts";
import { placeOf } from "@/lib/history/clean.ts";
import { openFiles, type Opened } from "@/lib/history/files.ts";
import type { Found } from "@/lib/history/keys.ts";
import { lookThrough, type Largest, type Look } from "@/lib/history/look.ts";
import { piecesOf } from "@/lib/history/pieces.ts";
import { brokenOff, daysText, lastDay, planOf, planText, type There } from "@/lib/history/plan.ts";
import { howMany, SOURCES, type Days, type Kind, type Source } from "@/lib/history/rows.ts";
import { COLUMN_NOTES, TEMPLATE, TEMPLATE_FILE } from "@/lib/history/template.ts";
import { UMAMI_FILE, UMAMI_SQL, umamiCommands } from "@/lib/history/umami.ts";
import type { ChannelRule } from "@/lib/ingest/channel.ts";

type Tool = Exclude<Source, "own">;
interface Props { siteId: string; timezone: string; /** For the channels of what is added up. */ hostnames: string[]; rules: ChannelRule[]; there: There }
/** What was found, and how it comes in: from files in this browser, or with a key that is typed in here. */
interface Seen { tool: Tool; look: Look; opened?: Opened; key?: string; website?: string }

const TOOLS: { value: Tool; label: string }[] = [{ value: "datafast", label: "DataFast (Beta)" }, { value: "plausible", label: "Plausible" }, { value: "google", label: "Google Analytics (Beta)" }, { value: "umami", label: "Umami" }, { value: "csv", label: "Another tool" }];
const LISTS: Partial<Record<Kind, string>> = { source: "sources", page: "pages", entry: "first pages", exit: "last pages", country: "countries", device: "devices", browser: "browsers", os: "systems", event: "events" };
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const asFile = (text: string, type: string) => `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
const UNTRIED = "We have not tried this with a real account yet. Compare the totals of a month when it is done, and write to us if they differ.";

/** A file that this page makes itself. */
const Download = ({ name, text, type, children }: { name: string; text: string; type: string; children: ReactNode }) => <a className={ui.link} href={asFile(text, type)} download={name}>{children}</a>;
const Steps = ({ children }: { children: ReactNode[] }) => <ol className={ui.numbered}>{children.map((step, i) => <li key={i}>{step}</li>)}</ol>;

/** Where the numbers come from, what there is, and what will happen, before anything is stored. */
export function Bring(props: Props) {
  const [tool, setTool] = useState<Tool | "">(""), [seen, setSeen] = useState<Seen | null>(null), [moving, setMoving] = useState(false);
  return <div className={ui.stack}>
    <Select label="Where does it come from?" placeholder="Choose the tool" value={tool} disabled={moving} onValueChange={value => { setTool(value as Tool); setSeen(null); }} options={TOOLS} />
    {tool && !seen && (tool === "datafast" || tool === "google" ? <KeyForm key={tool} {...props} tool={tool} onSeen={setSeen} /> : <FileForm key={tool} {...props} tool={tool} onSeen={setSeen} />)}
    {seen && <PlanCard {...props} seen={seen} onMoving={setMoving} onBack={() => setSeen(null)} />}
  </div>;
}

function FileForm({ siteId, timezone, tool, onSeen }: Props & { tool: Tool; onSeen: (seen: Seen) => void }) {
  const file = useRef<HTMLInputElement>(null), [reading, setReading] = useState<number | null>(null), [error, setError] = useState<string>(), [website, setWebsite] = useState(""), [over, setOver] = useState(false);
  const read = async (chosen: File[]) => {
    if (!chosen.length) return;
    setError(undefined); setReading(0);
    try {
      const opened = await openFiles(chosen.map(one => ({ name: one.name, blob: one })));
      let shown = 0;
      const look = await lookThrough(opened, (done, all) => { const now = all ? done / all : 1; if (now - shown >= .01) { shown = now; setReading(now); } });
      onSeen({ tool: opened.form === "plausible" ? "plausible" : tool === "umami" ? "umami" : "csv", look, opened });
    } catch (problem) { setError(problem instanceof Error ? problem.message : "This file cannot be read."); setReading(null); }
  };
  let commands: { direct: string; docker: string } | null = null, wrong: string | undefined;
  if (tool === "umami") try { commands = umamiCommands({ website, timezone }); } catch (problem) { wrong = (problem as Error).message; commands = umamiCommands({ timezone }); }
  return <div className={cx(ui.card, ui.form)}>
    {tool === "plausible" && <Steps>{[
      "In Plausible, open the gear next to your website, then Imports & exports.",
      "Press Prepare download. It can take 20 minutes, and Plausible writes to you when it is there. This is another export than the one from the dashboard.",
      "Choose the zip here, as it is.",
    ]}</Steps>}
    {tool === "umami" && <Steps>{[
      <><p>Put this file on the server that runs Umami: <Download name={UMAMI_FILE} text={UMAMI_SQL} type="application/sql">{UMAMI_FILE}</Download>. It only reads, and adds up the visits of each day.</p></>,
      <><Input label="Id of the website in Umami" value={website} onChange={event => setWebsite(event.target.value)} placeholder="98defd6e-e70d-4b1d-8a41-6cecdf391f58" description="It stands in Umami under Settings, Websites, Edit." error={wrong} autoComplete="off" spellCheck={false} />
        <p>Run one of these next to it. The first is for a database that you can reach, the second for the set-up of Umami in Docker.</p>
        <CodeBlock language="bash" filename="With psql" code={commands!.direct} /><CodeBlock language="bash" filename="With Docker" code={commands!.docker} /></>,
      "Choose the table that it wrote.",
    ]}</Steps>}
    {tool === "csv" && <>
      <p>From Fathom, Simple Analytics, PostHog, Matomo or a list of your own: a table with one row for each day, and more rows for pages, sources and the like. <Download name={TEMPLATE_FILE} text={TEMPLATE} type="text/csv">Download the template</Download> to see how it looks.</p>
      <details><summary className={ui.link}>What the columns mean</summary><dl className={ui.facts} style={{ marginTop: 12 }}>{COLUMN_NOTES.map(([columns, meaning]) => <div key={columns}><dt style={{ maxWidth: "40%" }}>{columns}</dt><dd>{meaning}</dd></div>)}</dl><p className={ui.hint} style={{ marginTop: 12 }}>Only date and visitors have to be there.</p></details>
    </>}
    <p className={ui.hint}>Your browser reads the file. Only sums by day are sent, and neither the file nor its name is kept.</p>
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row} data-over={over ? "" : undefined} onDragOver={event => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={event => { event.preventDefault(); setOver(false); if (reading === null) void read([...event.dataTransfer.files]); }}>
      <Button loading={reading !== null} onClick={() => file.current?.click()}>Choose {tool === "plausible" ? "the zip" : "a file"}</Button>
      <span className={ui.hint} role="status">{reading === null ? "Or drop it here." : `Looking through it, ${Math.floor(reading * 100)}%`}</span>
      <input ref={file} type="file" hidden multiple accept=".zip,.csv,.tsv,.txt,application/zip,text/csv" aria-label="Files with history" data-site={siteId} onChange={event => { const chosen = [...(event.target.files ?? [])]; event.target.value = ""; void read(chosen); }} />
    </div>
  </div>;
}

function KeyForm({ siteId, tool, onSeen }: Props & { tool: "datafast" | "google"; onSeen: (seen: Seen) => void }) {
  const { busy, error, act } = useAct(), [key, setKey] = useState(""), [website, setWebsite] = useState(""), [found, setFound] = useState<Extract<Found, { choices: unknown }> | null>(null), [mine, setMine] = useState(false);
  const look = (which: string) => act(() => lookAtTool(siteId, tool, key, which), ({ found }) => { if ("look" in found) onSeen({ tool, look: found.look, key, website: which }); else setFound(found); });
  return <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); look(website); }}>
    {tool === "datafast" ? <>
      <Alert tone="info" title="Bring your history before you cancel">DataFast deletes your data 30 days after you cancel, and 7 days after a trial.</Alert>
      <Steps>{[
        "In DataFast, open Account settings, then API.",
        "Make a token with websites:read and analytics:read, and with no other right.",
        "Paste it here. You can delete it in DataFast as soon as the import is done.",
      ]}</Steps>
      <PasswordField label="Token" value={key} onChange={event => { setKey(event.target.value); setFound(null); }} placeholder="dft_…" autoComplete="off" description="It is stored encrypted for as long as the numbers are being read, and never shown again." required />
    </> : <>
      <Steps>{[
        "In Google Cloud, make a project, and switch on the Google Analytics Data API and the Google Analytics Admin API for it.",
        "Open Service accounts and make one. Then open it, choose Keys, Add key, and take JSON. Your browser downloads a file.",
        "In Google Analytics, open Admin, then Property access management, and add the address of the service account as a Viewer.",
        "Paste everything that is in the file here.",
      ]}</Steps>
      <Textarea label="Key of the service account" rows={5} value={key} onChange={event => { setKey(event.target.value); setFound(null); }} placeholder={'{ "type": "service_account", … }'} spellCheck={false} autoComplete="off" description="It is stored encrypted for as long as the numbers are being read, and never shown again." style={{ fontFamily: "var(--font-code)" }} required />
      <Checkbox label="I own these numbers, and want FrondSight to keep them" checked={mine} onCheckedChange={value => setMine(value === true)} />
    </>}
    {found && found.choices.length > 0 ? <Select label={tool === "google" ? "Which property?" : "Which website?"} placeholder="Choose one" value={website} onValueChange={id => { setWebsite(id); look(id); }} options={found.choices.map(({ id, name }) => ({ value: id, label: name }))} />
      : (found || tool === "google") && <Input label={tool === "google" ? "Number of the property" : "Id of the website"} value={website} onChange={event => setWebsite(event.target.value)} placeholder={tool === "google" ? "123456789" : undefined} autoComplete="off" description={tool === "google" ? "It stands in Google Analytics under Admin, Property details. Leave it empty to choose from a list." : "It stands in the address of your dashboard at DataFast, after /dashboard/."} />}
    {found?.text && <Alert tone="info" title={found.text} />}
    {error && <Alert tone="danger" title={error} />}
    <p className={ui.hint}>{UNTRIED}</p>
    <div className={ui.row}><Button type="submit" loading={busy} disabled={!key.trim() || (tool === "google" && !mine)}>See what is there</Button>{busy && <span className={ui.hint} role="status">This can take half a minute.</span>}</div>
  </form>;
}

const Few = ({ title, rows }: { title: string; rows: Largest }) => rows.length ? <div><p className={ui.cardTitle}>{title}</p><dl className={ui.facts} style={{ marginTop: 8 }}>{rows.map(([name, visitors]) => <div key={name}><dt className={ui.breakAll} style={{ flex: "0 1 auto" }}>{name}</dt><dd>{count(visitors)}</dd></div>)}</dl></div> : null;

/** How far the sending is, or what became of it. */
type At = { is: "asking" } | { is: "sending" | "adding"; done: number } | { is: "done"; days: Days; lost: Days } | { is: "background" };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function PlanCard({ siteId, timezone, hostnames, rules, there, seen, onMoving, onBack }: Props & { seen: Seen; onMoving: (moving: boolean) => void; onBack: () => void }) {
  const { tool, look, opened } = seen, last = lastDay(there), end = look.last < last ? look.last : last, [from, setFrom] = useState(look.first), [to, setTo] = useState(end), [take, setTake] = useState<number[]>([]), [at, setAt] = useState<At>({ is: "asking" }), [error, setError] = useState<string>(), toast = useToast();
  const all = planOf(look, there), plan = planOf(look, there, { from, to, take }), days = howMany(plan.days), held = [...all.held, ...plan.taken.filter(({ id }) => !all.held.some(other => other.id === id))], before = opened && brokenOff(look, there), missing = look.missing.flatMap(kind => LISTS[kind] ?? []);
  const go = async () => {
    setError(undefined); onMoving(true);
    const wanted = { days: plan.days, mark: look.mark, take }, fail = (text: string) => { setError(text); setAt({ is: "asking" }); onMoving(false); };
    const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
    try {
      if (!opened) {
        setAt({ is: "sending", done: 0 });
        const started = await readTool(siteId, tool, seen.key ?? "", seen.website ?? "", wanted, look.timezone);
        if (!started.ok) return fail(started.error);
        setAt({ is: "background" }); onMoving(false); return toast("It is being read", "You can close this page.");
      }
      window.addEventListener("beforeunload", leaving); setAt({ is: "sending", done: 0 });
      const begun = await beginUpload(siteId, tool, wanted);
      if (!begun.ok) return fail(begun.error);
      let have = begun.pieces, pieces = 0;
      for (;;) {
        for await (const { n, text, done, all } of piecesOf(opened, look, begun.days, { have, place: placeOf({ hostnames, channel_rules: rules }) })) {
          pieces = n + 1;
          if (text !== null) { const problem = await send(`/api/app/${encodeURIComponent(siteId)}/import/${begun.id}/${n}`, text); if (problem) return fail(problem); }
          setAt({ is: "sending", done: all ? done / all : 1 });
        }
        let missing: number[] = [];
        for (;;) {
          const answer = await finishUpload(siteId, begun.id, pieces);
          if (!answer.ok) return fail(answer.error);
          if (answer.end.ready) { onMoving(false); return setAt({ is: "done", days: answer.end.days, lost: answer.end.lost }); }
          if (answer.end.missing.length) { missing = answer.end.missing; break; }
          setAt({ is: "adding", done: answer.end.done });
        }
        // Somebody else took them out of the way, so only these are sent again.
        have = Array.from({ length: pieces }, (_, i) => i).filter(i => !missing.includes(i));
      }
    } catch { fail("The connection was lost. Try again, and it goes on where it was."); }
    finally { window.removeEventListener("beforeunload", leaving); }
  };
  if (at.is === "done") return <div className={cx(ui.card, ui.stack)}>
    <p role="status">Done. {at.days.length ? `${daysText(at.days)} ${howMany(at.days) === 1 ? "is" : "are"} in your reports.` : "Another import has all of its days by now, so nothing of it counts."}{at.lost.length > 0 && at.days.length > 0 ? ` ${several(howMany(at.lost), "day")} stayed out, because something else has them by now.` : ""}</p>
    <div className={ui.row}><LinkButton href={`/${siteId}?range=all`} size="md">Look at them</LinkButton><Button variant="secondary" onClick={onBack}>Bring something else</Button></div>
  </div>;
  if (at.is === "background") return <div className={cx(ui.card, ui.stack)}><p role="status">{SOURCES[tool]} is being asked now. You can close this page, and the admins get a message when it is done. How far it is stands under “What is there”.</p><div className={ui.row}><Button variant="secondary" onClick={onBack}>Bring something else</Button></div></div>;
  const busy = at.is !== "asking";
  return <div className={cx(ui.card, ui.form)}>
    {before && <Alert tone="info" title="This file was on its way before">When you bring in the same days, it goes on where it was.</Alert>}
    <ul className={ui.bullets}>{planText(tool, look, there, plan).map(text => <li key={text}>{text}</li>)}</ul>
    {(look.largest.source.length > 0 || look.largest.page.length > 0) && <div className={ui.pair} style={{ alignItems: "start" }}><Few title="Largest sources" rows={look.largest.source} /><Few title="Largest pages" rows={look.largest.page} /></div>}
    {missing.length > 0 && <p className={ui.hint}>It has no {listed(missing)}, so those lists begin with FrondSight.</p>}
    {look.problems.length > 0 && <Alert tone="warning" title={`${several(look.bad, "row")} could not be read`}><ul className={ui.bullets}>{look.problems.slice(0, 3).map(text => <li key={text}>{text}</li>)}</ul></Alert>}
    <div className={ui.pair}><Input label="From" type="date" value={from} min={look.first} max={end} disabled={busy} onChange={event => setFrom(event.target.value || look.first)} /><Input label="To" type="date" value={to} min={look.first} max={end} disabled={busy} onChange={event => setTo(event.target.value || end)} /></div>
    {held.map(({ id, source }) => <Switch key={id} label={`Take the days that ${SOURCES[source]} has from this import`} checked={take.includes(id)} disabled={busy} onCheckedChange={on => setTake(on ? [...take, id] : take.filter(other => other !== id))} />)}
    <p className={ui.hint}>{look.timezone && look.timezone !== timezone ? `${SOURCES[tool]} counted its days in ${look.timezone}, and this site in ${timezone}. Each day stays as it was counted.` : `Each day stays as it was counted there. This site counts in ${timezone}.`} Sums say how many came, not who, so journeys, funnels and the rates of what visitors did begin with FrondSight.</p>
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button loading={busy} disabled={!days} onClick={() => void go()}>{days ? `Bring in ${several(days, "day")}` : "Nothing to bring in"}</Button><Button variant="ghost" disabled={busy} onClick={onBack}>Back</Button>
      <span className={ui.hint} role="status">{at.is === "sending" ? (opened ? `Sending, ${Math.floor(at.done * 100)}%. Keep this page open.` : "One moment.") : at.is === "adding" ? `Adding up, ${Math.floor(at.done * 100)}%` : ""}</span></div>
  </div>;
}

/** Sends one piece, and tries again for a while when nobody answers. Gives back what is wrong, or nothing. */
async function send(address: string, text: string): Promise<string | null> {
  for (let tries = 0; ; tries++) {
    try {
      const answer = await fetch(address, { method: "PUT", headers: { "content-type": "text/csv" }, body: text });
      if (answer.ok) return null;
      if (answer.status < 500 || tries >= 6) return (await answer.json().catch(() => null))?.error ?? "The server did not take this. Try again, and it goes on where it was.";
    } catch { if (tries >= 6) return "The connection was lost. Try again, and it goes on where it was."; }
    await pause(1_000 * 2 ** Math.min(tries, 4));
  }
}
