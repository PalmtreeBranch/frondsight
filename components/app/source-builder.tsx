"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { lookAtSource, saveSource, testSource } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Textarea } from "@/components/arc/textarea/textarea";
import { count, dateTime, money } from "@/lib/format.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import type { Table as SourceTable } from "@/lib/sync/catalog.ts";
import { compare } from "@/lib/sync/compare.ts";
import type { AccountStream, EventStream, Mapping } from "@/lib/sync/mapping.ts";
import type { Example, SourceCheck } from "@/lib/sync/run.ts";
import { customerTables, followable, freeName, fullName, merge, suggest, tableOf, type Site, type Suggested } from "@/lib/sync/suggest.ts";
import { conditionWords, describeAccount, describeEvent, eventLabel, isOpen, listed, plainTable, sayOnce } from "@/lib/sync/words.ts";
import { useAct } from "./act";
import { useToast } from "./providers";
import { AddLine, Keep, LineFields } from "./source-line";
import { cx, Table, ui } from "./ui";

export interface SourceInfo { id: string; name: string; url_env: string; mapping: Mapping }
interface Found { tables: SourceTable[]; cut: boolean; site: Site }
/** `first` keeps a line where it is, also after it has been switched off. */
type Line<T> = Suggested<T> & { first: boolean };
interface Draft { table: string | null; accounts: Line<AccountStream>[]; events: Line<EventStream>[] }
interface Answer { /** The address and mapping it is about. */ of: string; check: SourceCheck; grants: string; login: string }
interface Words { noun: string; nouns: string; timezone: string }

const first = <T,>(item: Suggested<T>): Line<T> => ({ ...item, first: item.on });
function prepare(found: Found, mapping?: Mapping, chosen?: string): Draft {
  const plan = merge(mapping, suggest(found.tables, found.site, chosen ?? mapping?.accounts?.[0]?.table), found.tables);
  return { table: plan.table, accounts: plan.accounts.map(first), events: plan.events.map(first) };
}
const mappingOf = (draft: Draft): Mapping => ({ accounts: draft.accounts.filter(item => item.on).map(item => item.stream), events: draft.events.filter(item => item.on).map(item => item.stream) });
const write = (mapping: Mapping) => JSON.stringify(mapping, null, 2);
function read(text: string): Mapping | undefined { try { const data = JSON.parse(text); return data && typeof data === "object" && !Array.isArray(data) ? data : undefined; } catch { return undefined; } }
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "SOURCE_BILLING_URL" is most likely the database of the billing. */
const nameFor = (variable = "") => { const word = variable.replace(/^SOURCE_|_?URL$/g, "").replace(/_+/g, " ").toLowerCase(); return !word || word === "database" ? "Production database" : `${capital(word)}${/ (database|db)$/.test(` ${word}`) ? "" : " database"}`; };
/** The first condition without a value, and the line it is on. */
function unfinished(draft: Draft): string | undefined {
  const event = draft.events.find(item => item.on && item.stream.where?.some(isOpen)), column = event?.stream.where!.find(isOpen)!.column;
  return event && `${eventLabel(event.stream)} has a condition on ${column} without a value. Fill it in, or take the condition away.`;
}
const about = (rows: number | null) => (rows === null ? undefined : `about ${count(rows)} ${rows === 1 ? "row" : "rows"}`);
const WHY = { sent: "This event already arrives in another way, and would count twice.", logged: "A log in this database already has this event, and it would count twice.", stripe: "Stripe already sends your payments, and they would count twice.", unsure: "Which of these rows are paid is not clear. Say it under Change, then tick this.", empty: "This table is still empty.", large: "Over five million rows, so the first read takes a long time." };

/** Who the customers are, and what is worth knowing about each of them. */
function Customers({ found, draft, noun, nouns, onChange, onChoose }: Words & { found: Found; draft: Draft; onChange: (accounts: Line<AccountStream>[]) => void; onChoose: (table: string) => void }) {
  const [main, ...others] = draft.accounts, table = main && tableOf(found.tables, main.stream.table), options = useMemo(() => customerTables(found.tables).map(item => ({ value: item.name, label: plainTable(item.name), detail: about(item.rows) })), [found]);
  // Kept while the box is unticked, so ticking it again brings the same condition back.
  const demo = useRef(main?.stream.exclude_when); if (main?.stream.exclude_when) demo.current = main.stream.exclude_when;
  const from = useRef(main?.stream.attribution); if (main?.stream.attribution) from.current = main.stream.attribution;
  const set = (change: Partial<AccountStream>) => onChange([{ ...main, stream: { ...main.stream, ...change } }, ...others]);
  return <div className={cx(ui.card, ui.form)}>
    <div><h3 className={ui.cardTitle}>Your {nouns}</h3><p className={ui.hint}>One row for each {noun}. Funnels, retention and revenue are counted per row here.</p></div>
    <div className={ui.fields}><Combobox label={`Table with your ${nouns}`} options={options} value={main ? fullName(main.stream.table) : ""} placeholder="Pick a table" onValueChange={value => { if (value) onChoose(value); }} /></div>
    {main && table && <>
      <Keep legend={`Keep about each ${noun}`} table={table} stream={main.stream} onChange={props => set({ props })} />
      {(from.current || demo.current) && <div className={ui.checks} style={{ paddingTop: 0 }}>
        {from.current && <Checkbox label="Where they came from" description={`Taken from ${listed(Object.values(from.current), "and")}`} checked={!!main.stream.attribution} onCheckedChange={on => set({ attribution: on === true ? from.current : undefined })} />}
        {demo.current && <Checkbox label="Leave out demos and tests" description={`When ${demo.current.map(conditionWords).join(" and ")}`} checked={!!main.stream.exclude_when} onCheckedChange={on => set({ exclude_when: on === true ? demo.current : undefined })} />}
      </div>}
    </>}
    {others.length > 0 && <div role="group" aria-label="From other tables"><p className={ui.legend}>From other tables</p><div className={ui.checks}>{others.map((item, i) => <Checkbox key={item.stream.name} label={describeAccount(item.stream)} description={`From ${plainTable(item.stream.table)}${item.rows === null ? "" : `, ${about(item.rows)}`}`} checked={item.on} onCheckedChange={on => onChange([main, ...others.map((other, at) => (at === i ? { ...other, on: on === true } : other))])} />)}</div></div>}
  </div>;
}

/** What happens, one line for each kind of event. */
function Events({ found, draft, noun, onChange }: Words & { found: Found; draft: Draft; onChange: (events: Line<EventStream>[]) => void }) {
  const [open, setOpen] = useState<string>(), taken = [...draft.accounts, ...draft.events].map(item => item.stream.name), all = useMemo(() => followable(found.tables, draft.table, found.site), [found, draft.table]);
  const missing = { date: "No date column", customer: `Leads to no ${noun}`, key: "No primary key" };
  const add = (name: string) => { const pick = all.get(name); if (!pick || !("stream" in pick)) return; const stream = { ...pick.stream, name: freeName(pick.stream.name, taken) }; onChange([...draft.events, { stream, rows: pick.rows, on: true, first: true }]); setOpen(stream.name); };
  const line = (item: Line<EventStream>) => {
    const { stream } = item, table = tableOf(found.tables, stream.table), change = (next: Partial<Line<EventStream>>) => onChange(draft.events.map(other => (other.stream.name === stream.name ? { ...other, ...next } : other)));
    const values = typeof stream.event === "string" ? undefined : table?.columns.find(column => column.name === (stream.event as { column: string }).column)?.values, label = eventLabel(stream, values), on = open === stream.name;
    return <li key={stream.name} className={ui.line}><div className={ui.lineHead}>
      <Checkbox label={label} description={`${describeEvent(stream)}${!stream.where?.length && item.rows ? `, ${about(item.rows)}` : ""}.${item.note ? ` ${WHY[item.note]}` : ""}`} checked={item.on} onCheckedChange={next => change({ on: next === true })} />
      {table && <Button variant="ghost" size="sm" aria-expanded={on} aria-label={`${on ? "Close" : "Change"} ${label}`} onClick={() => setOpen(on ? undefined : stream.name)}>{on ? "Close" : "Change"}</Button>}</div>
      {on && table && <LineFields stream={stream} table={table} noun={noun} currency={found.site.currency} onChange={next => change({ stream: next, on: true })} />}
    </li>;
  };
  const shown = draft.events.filter(item => item.first), rest = draft.events.filter(item => !item.first);
  return <div className={cx(ui.card, ui.form)}>
    <div><h3 className={ui.cardTitle}>What they do</h3><p className={ui.hint}>Every line becomes an event, for funnels, retention, attribution and alerts. All of its history comes along.</p></div>
    {shown.length > 0 ? <ul className={ui.lines}>{shown.map(line)}</ul> : <p className={ui.hint}>Nothing is followed yet.</p>}
    {rest.length > 0 && <details className={ui.more}><summary className={ui.link}>{rest.length} more that {rest.length === 1 ? "is" : "are"} off</summary><ul className={ui.lines}>{rest.map(line)}</ul></details>}
    <div className={ui.fields}><AddLine onAdd={add} options={found.tables.map(table => { const pick = all.get(table.name)!; return { value: table.name, label: plainTable(table.name), detail: "missing" in pick ? missing[pick.missing] : about(table.rows), disabled: "missing" in pick }; })} /></div>
  </div>;
}

const brief = (id: string) => (id.length > 16 ? `${id.slice(0, 8)}…` : id);
/** One real row, the way it would be stored. */
function Stored({ row, noun, timezone }: Omit<Words, "nouns"> & { row: Example }) {
  return <span className={ui.props}>
    {row.at && <span>{dateTime(row.at, timezone)}</span>}{row.name && <b>{humanEvent(row.name)}</b>}
    {row.account !== undefined && <span>{noun} {row.account ? <b className={ui.code} title={row.account}>{brief(row.account)}</b> : <b>unknown</b>}</span>}{row.user && <span>person <b className={ui.code} title={row.user}>{brief(row.user)}</b></span>}
    {Object.entries(row.props).map(([key, value]) => <span key={key}>{key} <b>{String(value)}</b></span>)}{row.revenue != null && <span>money <b>{money(row.revenue, row.currency ?? "USD")}</b></span>}{row.from && <span>came from <b>{row.from}</b></span>}{row.excluded && <Badge>Left out of reports</Badge>}
  </span>;
}

function Preview({ answer, mapping, tables, stale, ...words }: Words & { answer: Answer; mapping?: Mapping; tables: SourceTable[]; stale: boolean }) {
  const { check } = answer, counts = new Map(check.counts.map(row => [row.stream, row])), examples = new Map(check.examples.map(item => [item.stream, item.row]));
  const valuesOf = (stream: EventStream) => (typeof stream.event === "string" ? undefined : tableOf(tables, stream.table)?.columns.find(column => column.name === (stream.event as { column: string }).column)?.values);
  const rows = [...(mapping?.accounts ?? []).map((stream, i) => ({ name: stream.name, label: i ? describeAccount(stream) : capital(words.nouns), from: `From ${plainTable(stream.table)}` })), ...(mapping?.events ?? []).map(stream => ({ name: stream.name, label: eventLabel(stream, valuesOf(stream)), from: describeEvent(stream) }))].filter(row => counts.has(row.name));
  return <div className={cx(ui.stack, stale && ui.pending)}>
    {check.problems.length > 0 && <Alert tone="danger" title="This cannot be read yet"><ul className={ui.list}>{sayOnce(check.problems, mapping).map(problem => <li key={problem}>{problem}</li>)}</ul></Alert>}
    {rows.length > 0 && <div className={cx(ui.card, ui.flush)}><Table label="What would be stored" head={[{ label: "What" }, { label: "Newest row, as it would be stored" }, { label: "Rows", num: true }]}>{rows.map(row => { const { rows: total } = counts.get(row.name)!, example = examples.get(row.name); return <tr key={row.name}><td>{row.label}<span className={ui.cellSub}>{row.from}</span></td>
      <td>{example ? <Stored row={example} {...words} /> : <span className={ui.muted}>{total ? "The newest rows are left out. The notes below say why." : "No rows yet"}</span>}</td><td className={ui.num}>{total > 1_000_000 ? about(total)!.replace(/ rows$/, "") : count(total)}</td></tr>; })}</Table></div>}
    {check.warnings.length > 0 && <Alert tone="warning" title="Worth a look"><ul className={ui.list}>{sayOnce(check.warnings, mapping).map(warning => <li key={warning}>{warning}</li>)}</ul></Alert>}
  </div>;
}

/** Made in this browser and never sent to the server. Letters and digits only, so it fits into an address as it is. */
function newPassword(): string { const signs = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; return Array.from(crypto.getRandomValues(new Uint32Array(24)), n => signs[n % signs.length]).join(""); }

/** The way to a database user that can read what was picked and nothing else. */
function Rights({ answer: { check, grants, login }, variable }: { answer: Answer; variable: string }) {
  const [password] = useState(newPassword), sql = <CodeBlock language="sql" filename="Run this as the owner of your database" maxLines={12} code={grants.replace("CHANGE_ME", password)} />;
  if (!check.user) return null;
  if (!check.mighty) return check.denied ? <div className={cx(ui.card, ui.stack)}><div><h3 className={ui.cardTitle}>Let it read these columns</h3><p className={ui.hint}>FrondSight signs in as {check.user}, which may not read all of this yet. Run this, then preview again.</p></div>{sql}</div> : <p className={ui.hint}>FrondSight signs in as {check.user}, which can only read.</p>;
  return <details className={cx(ui.card, ui.more)} open={check.denied || undefined}><summary className={ui.link}>Use a database user that can only read this</summary><div className={ui.stack}>
    <p>FrondSight now signs in as {check.user}, which can also change your data. It never does, but with a user of its own it could not, and it would see only the columns you picked.</p>
    <ol className={ui.bullets}>
      <li>Run this in your database.{sql}</li>
      <li>{check.reader ? <>{login} already exists there and keeps its password. In <span className={ui.code}>.env</span>, put that user and password into <span className={ui.code}>{variable}</span>, between <span className={ui.code}>://</span> and the last <span className={ui.code}>@</span>.</> : <>In <span className={ui.code}>.env</span>, find <span className={ui.code}>{variable}</span> and replace what stands between <span className={ui.code}>://</span> and the last <span className={ui.code}>@</span> with this.<CodeBlock language="text" filename="User and password" code={`${login}:${password}`} /></>}</li>
      <li>Start FrondSight again with <span className={ui.code}>docker compose up -d</span>, and preview once more.</li>
    </ol></div></details>;
}

/** What saving means for the rows that have been read before. */
function Changes({ before, after, moved, noun, forget, onForget }: { before: Mapping; after: Mapping; moved: boolean; noun: string; forget: boolean; onForget: (forget: boolean) => void }) {
  const { gone, again, other, props, stale } = compare(before, after), streams = new Map([...(before.accounts ?? []), ...(before.events ?? []), ...(after.accounts ?? []), ...(after.events ?? [])].map(stream => [stream.name, stream]));
  const say = (names: string[], one: string, many: string) => `${capital(listed(names.map(name => { const stream = streams.get(name)!; return "time" in stream ? eventLabel(stream) : plainTable(stream.table); }), "and"))} ${names.length === 1 ? one : many}`;
  const lines = [moved && "The address is another one, so every row is looked at once more.", again.length > 0 && say(again, "is read again from the start, so old rows follow your change.", "are read again from the start, so old rows follow your changes."), other.length > 0 && say(other, "now reads other rows. What it brought before is removed first.", "now read other rows. What they brought before is removed first."), gone.length > 0 && say(gone, "is no longer read.", "are no longer read."), props.length > 0 && `${capital(listed(props, "and"))} ${props.length === 1 ? "is" : "are"} removed from every ${noun}.`].filter(line => line !== false);
  const brought = gone.some(name => "time" in streams.get(name)!), told = stale.length > 0;
  return <Alert tone="info" title={lines.length ? "What saving does" : "Nothing changes for rows that were read before"}>{lines.length > 0 && <div className={ui.stack}><ul className={ui.list}>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    {(brought || told) && <Checkbox label={told ? "Also remove what they brought" : "Also remove the events they brought"} description={told ? `${brought ? "Their events, and what" : "What"} they said about each ${noun}: ${listed(stale, "and")}. Leave this off to keep it as it was last read.` : "Leave this off to keep them in your reports."} checked={forget} onCheckedChange={on => onForget(on === true)} />}</div>}</Alert>;
}

/**
 * Picks what to read from a database. The tables are looked up, what seems useful is ticked, and one real row of each line
 * shows what would be stored. Nothing is copied before that.
 */
export function SourceBuilder({ siteId, source, variables, onDone, ...words }: Words & { siteId: string; source?: SourceInfo; variables: string[]; onDone?: () => void }) {
  const [env, setEnv] = useState(source?.url_env ?? variables[0] ?? "SOURCE_DATABASE_URL"), [name, setName] = useState(source?.name ?? nameFor(env)), [found, setFound] = useState<Found>(), [draft, setDraft] = useState<Draft>();
  const [text, setText] = useState<string>(), [answer, setAnswer] = useState<Answer>(), [forget, setForget] = useState(false), [odd, setOdd] = useState(false), looking = useAct(), { busy, error, setError, act } = useAct(), toast = useToast();
  const written = text ?? (draft ? write(mappingOf(draft)) : ""), of = `${env}\n${written}`, fresh = answer?.of === of, ready = fresh && answer.check.ok, mapping = useMemo(() => read(written), [written]), choices = [...new Set([...variables, ...(source ? [source.url_env] : [])])];
  // What is read now is where a change starts, and with another address the choices so far. A new connection starts from what its own tables suggest.
  const kept = useRef(source?.mapping);
  const look = (start = kept.current) => { looking.act(() => lookAtSource(siteId, source?.id ?? null, env), next => { setFound(next); setDraft(prepare(next, start)); setText(undefined); setAnswer(undefined); }); };
  useEffect(() => { if (source) look(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (next: string) => { if (source && draft) kept.current = mappingOf(draft); if (name === nameFor(env)) setName(nameFor(next)); setEnv(next); setFound(undefined); setDraft(undefined); setError(undefined); };
  const preview = () => { const open = text === undefined && draft && unfinished(draft); if (open) setError(open); else test(); };
  const test = () => act(() => testSource(siteId, { url_env: env, mapping: written }), async result => {
    setAnswer({ ...result, of });
    // With the right to read, the lists can show what a column holds.
    if (answer?.check.denied && !result.check.denied && draft && text === undefined) { const next = await lookAtSource(siteId, source?.id ?? null, env).catch(() => undefined); if (next?.ok) { setFound(next); setDraft(now => now && prepare(next, mappingOf(now))); } }
  });
  const seen = useRef<HTMLDivElement>(null);
  // The button is below everything, and what it shows starts above it.
  useEffect(() => { if (answer) seen.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [answer]);
  const save = () => act(() => saveSource(siteId, source?.id ?? null, { name, url_env: env, mapping: written, forget }), () => { toast(source ? "Changes saved" : "Database connected", "Reading it now, and every few minutes from here on."); onDone?.(); });
  const asForm = () => { const typed = read(written); setOdd(!typed); if (typed && found) { setDraft(prepare(found, typed)); setText(undefined); } };
  return <form className={ui.stack} onSubmit={event => { event.preventDefault(); if (!written) look(); else if (ready) save(); else preview(); }}>
    <div className={cx(ui.card, ui.form)}>
      <div className={ui.fields}><Input label="Name" value={name} onChange={event => setName(event.target.value)} maxLength={60} required />
        <Select label="Address from" value={env} options={choices.map(value => ({ value, label: value }))} onValueChange={move} description="The address stays on the server and is never shown." /></div>
      {looking.error && <Alert tone="danger" title={looking.error} />}
      <div className={ui.row}>{!found && <Button type={written ? "button" : "submit"} variant={written ? "secondary" : "primary"} loading={looking.busy} onClick={written ? () => look(mapping) : undefined}>Look at the tables</Button>}
        {found && <span className={ui.hint} role="status">{found.tables.length ? <>{count(found.tables.length)} {found.tables.length === 1 ? "table" : "tables"} found{found.cut && ", the largest ones"}. {source ? "What you read now is ticked." : "What looks useful is ticked."} Nothing is copied before you {source ? "save" : "connect"}.</> : "This database has no tables of its own yet."}</span>}
        {!found && text === undefined && <Button variant="ghost" onClick={() => setText(kept.current ? write(kept.current) : "")}>{source ? "Edit as text" : "Paste a mapping"}</Button>}
        {!written && onDone && <Button variant="ghost" onClick={onDone}>Cancel</Button>}</div>
    </div>
    {text !== undefined ? <div className={cx(ui.card, ui.form)}><Textarea label="Mapping" value={text} onChange={event => { setText(event.target.value); setOdd(false); }} rows={20} spellCheck={false} placeholder='{ "accounts": [...], "events": [...] }' description="The same choices as JSON. Only the columns named here ever leave your database." error={odd ? "This is not valid JSON yet." : undefined} style={{ fontFamily: "var(--font-code)", fontSize: 13 }} /></div>
      : found && draft && found.tables.length > 0 && <>
        <Customers key={draft.table} {...words} found={found} draft={draft} onChange={accounts => setDraft({ ...draft, accounts })} onChoose={table => setDraft(prepare(found, undefined, table))} />
        {draft.table && <Events {...words} found={found} draft={draft} onChange={events => setDraft({ ...draft, events })} />}</>}
    {answer && written && <div ref={seen} className={ui.seen}><Preview {...words} answer={answer} mapping={mapping} tables={found?.tables ?? []} stale={!fresh} /></div>}
    {fresh && source && ready && mapping && <Changes before={source.mapping} after={mapping} moved={env !== source.url_env} noun={words.noun} forget={forget} onForget={setForget} />}
    {fresh && <Rights answer={answer} variable={env} />}
    {error && <Alert tone="danger" title={error} />}
    {written && <div className={cx(ui.row, ui.between)}><div className={ui.row}><Button type="submit" loading={busy}>{ready ? (source ? "Save changes" : "Connect database") : answer ? "Preview again" : "Preview what is read"}</Button>{onDone && <Button variant="secondary" disabled={busy} onClick={onDone}>Cancel</Button>}</div>
      {found && (text === undefined ? <Button variant="ghost" onClick={() => setText(written)}>Edit as text</Button> : <Button variant="ghost" onClick={asForm}>Back to the form</Button>)}</div>}
  </form>;
}

/** Before the server knows any address. */
export function NoDatabase() {
  return <div className={cx(ui.card, ui.stack)}>
    <div><h3 className={ui.cardTitle}>Tell the server where your database is</h3><p className={ui.hint}>The address stays on the server. It is never stored here and never shown.</p></div>
    <ol className={ui.bullets}>
      <li>Copy the connection string of your database. Most hosts show it under Connect.</li>
      <li>Add it to <span className={ui.code}>.env</span>, next to <span className={ui.code}>docker-compose.yml</span>. The name starts with <span className={ui.code}>SOURCE_</span> and ends with <span className={ui.code}>URL</span>.<CodeBlock language="bash" filename=".env" code="SOURCE_DATABASE_URL=postgres://user:password@host:5432/database" /></li>
      <li>Start FrondSight again, then reload this page.<CodeBlock language="bash" filename="Terminal" code="docker compose up -d" /></li>
    </ol>
    <p className={ui.hint}>Any user of that database works to begin with. Once you have picked what to read, you get the SQL for one that can see that and nothing else. A database on this computer, outside Docker, has the host <span className={ui.code}>host.docker.internal</span>.</p>
  </div>;
}
