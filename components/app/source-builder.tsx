"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lookAtSource, saveSource, testSource } from "@/app/actions/sources";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Textarea } from "@/components/arc/textarea/textarea";
import { an, count, date, dateTime, money } from "@/lib/format.ts";
import { STATUS } from "@/lib/names.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { asReader } from "@/lib/sync/address.ts";
import type { Table as SourceTable } from "@/lib/sync/catalog.ts";
import type { SourceCheck } from "@/lib/sync/check.ts";
import { compare } from "@/lib/sync/compare.ts";
import { fullName, linesOf, parseMapping, startFrom, startOf, type AccountStream, type EventStream, type LeadStream, type Mapping, type SubscriptionStream } from "@/lib/sync/mapping.ts";
import { tableOf } from "@/lib/sync/names.ts";
import { theirIdColumns } from "@/lib/sync/offers.ts";
import type { Example } from "@/lib/sync/readers.ts";
import { customerTables, followable, freeName, merge, suggest, toldBySubscription, type Followed, type Note, type Site, type Suggested } from "@/lib/sync/suggest.ts";
import { conditionWords, describeAccount, describeEvent, describeLead, describeSubscription, eventLabel, isOpen, leadLabel, listed, listLines, nameOf, plainTable, sayOnce } from "@/lib/sync/words.ts";
import { useAct } from "./act";
import { useService, useToast } from "./providers";
import { AddressField, Beginning, hasOwn, placeText, ReaderSteps, sameDatabase, titleOf, understand, type NewUser } from "./source-address";
import { AddLine, ColumnSelect, EventFields, Keep, LeadFields, named } from "./source-line";
import { SubscriptionFields } from "./source-worth";
import { cx, Table, ui } from "./ui";

export interface SourceInfo { id: string; name: string; url_env: string; address: string | null; mapping: Mapping }
interface Found { tables: SourceTable[]; cut: boolean; site: Site; /** What was read from this address before it was disconnected. */ former?: Mapping }
/** `first` keeps a line where it is, also after it has been switched off. */
type Line<T> = Suggested<T> & { first: boolean };
interface Draft { table: string | null; accounts: Line<AccountStream>[]; subscriptions: Line<SubscriptionStream>[]; events: Line<EventStream>[]; leads: Line<LeadStream>[] }
interface Answer { /** The address and mapping it is about. */ of: string; mapping: Mapping; check: SourceCheck; grants: string; login: string }
interface Words { noun: string; nouns: string; timezone: string }
/** What every form for a database has to know. On a service `ip` is where it calls from, and `plan` the page on which one is chosen. */
export interface Setting extends Words { siteId: string; variables: string[]; ip?: string; plan?: string; /** What has been read stays, because they may not delete. */ keeps?: boolean }

// One that is only off because the subscriptions tell it is wanted as soon as they do not.
const first = <T,>(item: Suggested<T>): Line<T> => ({ ...item, on: item.on || item.note === "told", first: item.on });
function prepare(found: Found, mapping?: Mapping, chosen?: string): Draft {
  const { table, accounts, subscriptions, events, leads } = merge(mapping, suggest(found.tables, found.site, chosen ?? mapping?.accounts?.[0]?.table), found.tables);
  return { table, accounts: accounts.map(first), subscriptions: subscriptions.map(first), events: events.map(first), leads: leads.map(first) };
}
/** Whoever reads the subscriptions in a table is told by them when one starts and ends. The same as an event of its own would count twice. */
const isTold = (draft: Draft, stream: EventStream) => toldBySubscription(stream.event) && draft.subscriptions.some(item => item.on && fullName(item.stream.table) === fullName(stream.table));
const ticked = <T,>(items: Line<T>[]) => items.filter(item => item.on).map(item => item.stream);
/** Only the kinds that are read, so that it stays short as text. */
const mappingOf = (draft: Draft): Mapping => Object.fromEntries(Object.entries({ accounts: ticked(draft.accounts), subscriptions: ticked(draft.subscriptions), events: ticked(draft.events).filter(stream => !isTold(draft, stream)), leads: ticked(draft.leads) }).filter(([, list]) => list.length));
const write = (mapping: Mapping) => JSON.stringify(mapping, null, 2);
/** What somebody wrote by hand, or what is wrong with it. */
function read(text: string): { mapping?: Mapping; wrong?: string } {
  let data;
  try { data = JSON.parse(text); } catch { return { wrong: "This is not valid JSON yet." }; }
  try { parseMapping(data); return { mapping: data }; } catch (error) { return { wrong: (error as Error).message }; }
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "SOURCE_BILLING_URL" is most likely the database of the billing. */
const nameFor = (variable = "") => { const word = variable.replace(/^SOURCE_|_?URL$/g, "").replace(/_+/g, " ").toLowerCase(); return !word || word === "database" ? "Production database" : `${capital(word)}${/ (database|db)$/.test(` ${word}`) ? "" : " database"}`; };
/** What is still missing before anything can be read: a condition without a value, or a price. */
function unfinished(draft: Draft): string | undefined {
  const lines = linesOf(mappingOf(draft));
  if (!lines.length) return "Nothing is ticked yet. Pick a table to read first.";
  for (const line of lines) {
    const name = capital(nameOf(line)), column = line.stream.where?.find(isOpen)?.column;
    if (column) return `${name} ${line.kind === "events" ? "has" : "have"} a condition on ${column} without a value. Fill it in, or take the condition away.`;
    if (line.kind === "subscriptions" && !line.stream.prices && !line.stream.amount) return `${name} have no price yet. Open Change and pick the column with it, or write it down.`;
  }
}
const about = (rows: number | null) => (rows === null ? undefined : `about ${count(rows)} ${rows === 1 ? "row" : "rows"}`);
const EMPTY = "This table is still empty.", WHY = {
  events: { sent: "This event already arrives in another way, and would count twice.", logged: "A log in this database already has this event, and it would count twice.", stripe: "A payment provider already sends your payments, and they would count twice.", unsure: "Which of these rows are paid is not clear. Say it under Change, then tick this.", empty: EMPTY, large: "Over five million rows, so the first read takes a long time." },
  subscriptions: { prices: "No column says what they cost. Write it down under Change.", unsure: "Tick this if they are paid again and again, such as every month.", stripe: "A payment provider already tells about its own. Tick this if these are others, such as the ones you invoice yourself, or if a column that you choose under Change holds their ids from there.", empty: EMPTY }, leads: { empty: EMPTY },
} satisfies Record<string, Partial<Record<Note, string>>>;

/** Who the customers are, and what is worth knowing about each of them. */
function Customers({ found, draft, noun, nouns, onChange, onChoose }: Words & { found: Found; draft: Draft; onChange: (accounts: Line<AccountStream>[]) => void; onChoose: (table: string) => void }) {
  const [main, ...others] = draft.accounts, table = main && tableOf(found.tables, main.stream.table), options = useMemo(() => customerTables(found.tables).map(item => ({ value: item.name, label: plainTable(item.name), detail: about(item.rows) })), [found]);
  // Kept while the box is unticked, so ticking it again brings the same condition back.
  const on = !!main?.on, demo = useRef(main?.stream.exclude_when); if (main?.stream.exclude_when) demo.current = main.stream.exclude_when;
  const from = useRef(main?.stream.attribution); if (main?.stream.attribution) from.current = main.stream.attribution;
  const set = (change: Partial<AccountStream>) => onChange([{ ...main, stream: { ...main.stream, ...change } }, ...others]), payers = table ? theirIdColumns(table) : [];
  return <div className={cx(ui.card, ui.form)}>
    <div><h3 className={ui.cardTitle}>Your {nouns}</h3><p className={ui.hint}>One row for each {noun}. Funnels, retention and revenue are counted per row here.</p></div>
    {!main && <p className={ui.hint}>No table here looks like it. Pick the one that is, or leave this empty when your {nouns} are in another database.</p>}
    <div className={ui.fields}><Combobox label={`Table with your ${nouns}`} options={options} value={on ? fullName(main.stream.table) : ""} placeholder="Not in this database" onValueChange={value => (main && (!value || value === fullName(main.stream.table)) ? onChange([{ ...main, on: !!value }, ...others]) : value && onChoose(value))} /></div>
    {on && table && <>
      <Keep legend={`Keep about each ${noun}`} table={table} line={{ kind: "accounts", stream: main.stream }} onChange={props => set({ props })} />
      {(payers.length > 0 || main.stream.stripe_customer) && <div className={ui.fields}><ColumnSelect label="Their id at your payment provider" description={`So that a payment finds its ${noun}.`} value={main.stream.stripe_customer} options={payers.map(named)} onChange={next => set({ stripe_customer: next })} /></div>}
      {(from.current || demo.current) && <div className={ui.checks} style={{ paddingTop: 0 }}>
        {from.current && <Checkbox label="Where they came from" description={`Taken from ${listed(Object.values(from.current), "and")}`} checked={!!main.stream.attribution} onCheckedChange={on => set({ attribution: on === true ? from.current : undefined })} />}
        {demo.current && <Checkbox label="Leave out demos and tests" description={`When ${demo.current.map(conditionWords).join(" and ")}`} checked={!!main.stream.exclude_when} onCheckedChange={on => set({ exclude_when: on === true ? demo.current : undefined })} />}
      </div>}
    </>}
    {others.length > 0 && <div role="group" aria-label="From other tables"><p className={ui.legend}>From other tables</p><div className={ui.checks}>{others.map((item, i) => <Checkbox key={item.stream.name} label={describeAccount(item.stream)} description={`From ${plainTable(item.stream.table)}${item.rows === null ? "" : `, ${about(item.rows)}`}`} checked={item.on} onCheckedChange={on => onChange([main, ...others.map((other, at) => (at === i ? { ...other, on: on === true } : other))])} />)}</div></div>}
  </div>;
}

type Kept = SubscriptionStream | EventStream | LeadStream;
interface LinesProps<T extends Kept> {
  title: string; hint: string; /** Said when there is nothing. */ none: string; more: string; found: Found; noun: string; items: Line<T>[];
  /** The names of every line there is, because no two can have the same. */
  taken: string[];
  /** Every table, and how it would be read as this kind. */
  options: Map<string, Followed<T>>;
  label: (stream: T) => string; says: (stream: T) => string; why: Partial<Record<Note, string>>;
  /** Why a line is not read, whatever is ticked. */
  blocked?: (stream: T) => string | undefined;
  /** The long list of events starts with those that are on. */
  long?: boolean;
  fields: (stream: T, table: SourceTable, onChange: (next: T) => void) => ReactNode; onChange: (items: Line<T>[]) => void;
}
/** Everything of one kind that is read or could be, and a way to read any other table. */
function Lines<T extends Kept>({ title, hint, none, more, found, noun, items, taken, options, label, says, why, blocked, long, fields, onChange }: LinesProps<T>) {
  const [open, setOpen] = useState<string>(), missing = { date: "No date column", customer: `Leads to no ${noun}`, key: "No primary key" }, isOn = (item: Line<T>) => item.on && !blocked?.(item.stream);
  const add = (name: string) => { const pick = options.get(name); if (!pick || !("stream" in pick)) return; const stream = { ...pick.stream, name: freeName(pick.stream.name, taken) }; onChange([...items, { stream, rows: tableOf(found.tables, name)?.rows ?? null, on: true, first: true }]); setOpen(stream.name); };
  const line = (item: Line<T>) => {
    const { stream } = item, table = tableOf(found.tables, stream.table), called = label(stream), on = open === stream.name, told = blocked?.(stream), note = told ?? (item.note && why[item.note]), change = (next: Partial<Line<T>>) => onChange(items.map(other => (other.stream.name === stream.name ? { ...other, ...next } : other)));
    // A note that asks for something is answered by the change.
    const edited = (next: T) => change({ stream: next, on: true, note: item.note === "prices" || item.note === "unsure" ? undefined : item.note });
    return <li key={stream.name} className={ui.line}><div className={ui.lineHead}>
      <Checkbox label={called} description={`${says(stream)}${!stream.where?.length && item.rows ? `, ${about(item.rows)}` : ""}.${note ? ` ${note}` : ""}`} checked={isOn(item)} disabled={!!told} onCheckedChange={next => change({ on: next === true })} />
      {table && !told && <Button variant="ghost" size="sm" aria-expanded={on} aria-label={`${on ? "Close" : "Change"} ${called}`} onClick={() => setOpen(on ? undefined : stream.name)}>{on ? "Close" : "Change"}</Button>}</div>
      {on && table && !told && fields(stream, table, edited)}
    </li>;
  };
  const shown = long ? items.filter(item => item.first) : items, rest = long ? items.filter(item => !item.first) : [], off = rest.filter(item => !isOn(item)).length;
  return <div className={cx(ui.card, ui.form)}>
    <div><h3 className={ui.cardTitle}>{title}</h3><p className={ui.hint}>{hint}</p></div>
    {shown.length > 0 ? <ul className={ui.lines}>{shown.map(line)}</ul> : <p className={ui.hint}>{none}</p>}
    {rest.length > 0 && <details className={ui.more}><summary className={ui.link}>{off ? `${off} more that ${off === 1 ? "is" : "are"} off` : `${rest.length} more`}</summary><ul className={ui.lines}>{rest.map(line)}</ul></details>}
    <div className={ui.fields}><AddLine label={more} onAdd={add} options={found.tables.map(table => { const pick = options.get(table.name)!; return { value: table.name, label: plainTable(table.name), detail: "missing" in pick ? missing[pick.missing] : about(table.rows), disabled: "missing" in pick }; })} /></div>
  </div>;
}

/** What they pay for, what they do, and who asked for something before that. */
function Kinds({ found, draft, words, noun, onChange }: Words & { found: Found; draft: Draft; words: SourceCheck["words"]; onChange: (change: Partial<Draft>) => void }) {
  const all = useMemo(() => followable(found.tables, draft.table, found.site), [found, draft.table]), taken = [...draft.accounts, ...draft.subscriptions, ...draft.events, ...draft.leads].map(item => item.stream.name), { currency } = found.site;
  const by = <T,>(pick: (item: (typeof all)[number]) => Followed<T>) => new Map(all.map(item => [item.table.name, pick(item)])), shared = { found, noun, taken };
  // Without a table of the customers, a column such as "org_id" can still say whose a row is.
  const theirs = !!draft.table || draft.subscriptions.length + draft.events.length > 0 || all.some(item => "stream" in item.event);
  const valuesOf = (stream: EventStream) => (typeof stream.event === "string" ? undefined : tableOf(found.tables, stream.table)?.columns.find(column => column.name === (stream.event as { column: string }).column)?.values);
  return <>
    {theirs && <Lines {...shared} title="Subscriptions" hint="What is paid again and again, also when you send the invoices yourself. Every row is one subscription, followed from its first day to its last." none="No table here looks like it holds subscriptions." more="Read subscriptions from another table"
      items={draft.subscriptions} options={by(item => item.subscription)} why={WHY.subscriptions} label={stream => capital(plainTable(stream.table).replace(/[._]+/g, " "))} says={describeSubscription} onChange={subscriptions => onChange({ subscriptions })}
      fields={(stream, table, change) => <SubscriptionFields stream={stream} table={table} tables={found.tables} words={words.filter(item => item.stream === stream.name)} noun={noun} currency={currency} onChange={change} />} />}
    {theirs && <Lines {...shared} long title="What they do" hint="Every line becomes an event, for funnels, retention, attribution and alerts. All of its history comes along." none="Nothing is followed yet." more="Follow another table"
      items={draft.events} options={by(item => item.event)} why={WHY.events} label={stream => eventLabel(stream, valuesOf(stream))} says={describeEvent} onChange={events => onChange({ events })} blocked={stream => (isTold(draft, stream) ? "The subscriptions above tell this themselves." : undefined)}
      fields={(stream, table, change) => <EventFields stream={stream} table={table} noun={noun} currency={currency} onChange={change} />} />}
    <Lines {...shared} title="Leads" hint={`Who asked for something before becoming ${an(noun)}, such as a demo. Names, addresses and messages are not offered here, and never read.`} none="No table here looks like it holds leads." more="Read leads from another table"
      items={draft.leads} options={by(item => item.lead)} why={WHY.leads} label={leadLabel} says={describeLead} onChange={leads => onChange({ leads })} fields={(stream, table, change) => <LeadFields stream={stream} table={table} noun={noun} onChange={change} />} />
  </>;
}

const brief = (id: string) => (id.length > 16 ? `${id.slice(0, 8)}…` : id);
/** One real row, the way it would be stored. */
function Stored({ row, noun, timezone }: Omit<Words, "nouns"> & { row: Example }) {
  // Only a subscription has a plan, and goes on.
  const runs = row.plan !== undefined;
  return <span className={ui.props}>
    {row.at && <span>{runs ? `since ${date(row.at, timezone)}` : dateTime(row.at, timezone)}</span>}{row.name && <b>{humanEvent(row.name)}</b>}
    {row.account !== undefined && <span>{noun} {row.account ? <b className={ui.code} title={row.account}>{brief(row.account)}</b> : <b>unknown</b>}</span>}{row.user && <span>person <b className={ui.code} title={row.user}>{brief(row.user)}</b></span>}
    {Object.entries(row.props).map(([key, value]) => <span key={key}>{key} <b>{String(value)}</b></span>)}{row.plan && <span>plan <b>{row.plan}</b></span>}{row.status && <span>status <b>{runs ? STATUS[row.status as keyof typeof STATUS] : row.status}</b></span>}{row.revenue != null && <span>{runs ? "worth" : "money"} <b>{money(row.revenue, row.currency ?? "USD")}{runs && " a month"}</b></span>}{row.from && <span>came from <b>{row.from}</b></span>}{row.excluded && <Badge>Left out of reports</Badge>}
  </span>;
}

function Preview({ answer: { check, mapping }, tables, stale, ...words }: Words & { answer: Answer; tables: SourceTable[]; stale: boolean }) {
  const counts = new Map(check.counts.map(row => [row.stream, row])), examples = new Map(check.examples.map(item => [item.stream, item.row]));
  const valuesOf = (stream: EventStream) => (typeof stream.event === "string" ? undefined : tableOf(tables, stream.table)?.columns.find(column => column.name === (stream.event as { column: string }).column)?.values);
  const rows = listLines(mapping, words.nouns, valuesOf).filter(row => counts.has(row.name));
  return <div className={cx(ui.stack, stale && ui.pending)}>
    {check.problems.length > 0 && <Alert tone="danger" title="This cannot be read yet"><ul className={ui.list}>{sayOnce(check.problems, mapping).map(problem => <li key={problem}>{problem}</li>)}</ul></Alert>}
    {rows.length > 0 && <div className={cx(ui.card, ui.flush)}><Table label="What would be stored" head={[{ label: "What" }, { label: "Newest row, as it would be stored" }, { label: "Rows", num: true }]}>{rows.map(row => { const { rows: total } = counts.get(row.name)!, example = examples.get(row.name); return <tr key={row.name}><td>{row.label}<span className={ui.cellSub}>{row.from}</span></td>
      <td>{example ? <Stored row={example} {...words} /> : <span className={ui.muted}>{total ? "The newest rows are left out. The notes below say why." : "No rows yet"}</span>}</td><td className={ui.num}>{total > 1_000_000 ? about(total)!.replace(/ rows$/, "") : count(total)}</td></tr>; })}</Table></div>}
    {check.warnings.length > 0 && <Alert tone="warning" title="Worth a look"><ul className={ui.list}>{sayOnce(check.warnings, mapping).map(warning => <li key={warning}>{warning}</li>)}</ul></Alert>}
  </div>;
}

/** Puts the reader back into a field, with what is wrong in it ready to be replaced. */
const retype = (field: HTMLInputElement | null) => { field?.focus(); field?.select(); };

/** Made in this browser. Letters and digits only, so it fits into an address as it is. */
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
function Changes({ before, after, moved, noun, keeps, forget, onForget }: { keeps?: boolean; before: Mapping; after: Mapping; moved: boolean; noun: string; forget: boolean; onForget: (forget: boolean) => void }) {
  const { gone, again, other, props, stale } = compare(before, after), all = new Map([...linesOf(before), ...linesOf(after)].map(line => [line.stream.name, line])), kindOf = (name: string) => all.get(name)!.kind, pays = (name: string) => kindOf(name) === "subscriptions";
  // "The leads in demo_requests" are many, and "project created" is one.
  const say = (names: string[], one: string, many: string) => names.length > 0 && `${capital(listed(names.map(name => nameOf(all.get(name)!)), "and"))} ${names.length > 1 || /^(subscriptions|leads)$/.test(kindOf(names[0])) ? many : one}`;
  const lines = [moved && "The address is another one, so every row is looked at once more.", say(again, "is read again from the start, so old rows follow your change.", "are read again from the start, so old rows follow your changes."), say(other.filter(name => !pays(name)), "now reads other rows. What it brought before is removed first.", "now read other rows. What they brought before is removed first."),
    say(other.filter(pays), "", "are worked out from the start. A price that has changed since they were first read counts as if it had always been like today."), say(gone.filter(name => !pays(name)), "is no longer read.", "are no longer read."), say(gone.filter(pays), "", "are no longer read, and leave the reports."),
    props.length > 0 && `${capital(listed(props, "and"))} ${props.length === 1 ? "is" : "are"} removed from every ${noun}.`].filter(line => line !== false);
  const kinds = new Set(gone.map(kindOf)), brought = [kinds.has("events") && "events", kinds.has("leads") && "leads"].filter(Boolean).join(" and "), told = stale.length > 0;
  return <Alert tone="info" title={lines.length ? "What saving does" : "Nothing changes for rows that were read before"}>{lines.length > 0 && <div className={ui.stack}><ul className={ui.list}>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    {(brought || told) && keeps && <p>What they brought stays. An admin can remove it.</p>}
    {(brought || told) && !keeps && <Checkbox label={told ? "Also remove what they brought" : `Also remove the ${brought} they brought`} description={told ? `${brought ? `Their ${brought}, and what` : "What"} they said about each ${noun}: ${listed(stale, "and")}. Leave this off to keep it as it was last read.` : "Leave this off to keep them in your reports."} checked={forget} onCheckedChange={on => onForget(on === true)} />}</div>}</Alert>;
}

/** Said once a wait has become a long one. */
function Patience({ busy, children }: { busy: boolean; children: string }) {
  const [long, setLong] = useState(false);
  useEffect(() => { if (!busy) return; const timer = setTimeout(() => setLong(true), 4_000); return () => { clearTimeout(timer); setLong(false); }; }, [busy]);
  return <span className={ui.hint} role="status">{busy && long && children}</span>;
}

/**
 * Picks what to read from a database. The tables are looked up, what seems useful is ticked, and one real row of each line
 * shows what would be stored. Nothing is copied before that.
 */
export function SourceBuilder({ siteId, source, variables, ip, plan, keeps, elsewhere, onDone, ...words }: Setting & { source?: SourceInfo; /** Begins with another address, and not with the tables. */ elsewhere?: boolean; onDone?: (saved?: boolean) => void }) {
  const { hosted } = useService(), stored = source?.address ?? null, /** The button that opened this is gone. */ opened = !source && !!onDone;
  // Which database is meant: the name of a setting, and on a service the address itself. Empty there means the one that is stored.
  const [env, setEnv] = useState(hosted ? "" : source?.url_env || variables[0] || "SOURCE_DATABASE_URL"), [asking, setAsking] = useState(hosted && (elsewhere || !stored)), [named, setName] = useState(source?.name), name = named ?? (hosted ? titleOf(env) : nameFor(env)), [found, setFound] = useState<Found>(), [draft, setDraft] = useState<Draft>();
  const [text, setText] = useState<string>(), [answer, setAnswer] = useState<Answer>(), [forget, setForget] = useState(false), [odd, setOdd] = useState<string>(), [user, setUser] = useState<NewUser>(() => ({ made: newPassword(), ours: false, typed: "", renew: false })), looking = useAct(), { busy, error, setError, act } = useAct(), toast = useToast();
  const written = text ?? (draft ? write(mappingOf(draft)) : ""), of = `${env}\n${written}`, fresh = answer?.of === of, before = source?.mapping ?? found?.former, choices = [...new Set([...variables, ...(source?.url_env ? [source.url_env] : [])])];
  // A service only keeps the address of a user who can do nothing but read, so the way to Connect leads through making one.
  const making = hosted && fresh && !!env && !!answer.check.mighty && (answer.check.ok || answer.check.denied), ready = fresh && answer.check.ok && !making;
  // The button that was pressed is often gone afterwards. The field takes over when something is wrong with the address, and otherwise the line that says what was found.
  const [next, setNext] = useState<{ to: "field" | "told" }>(), field = useRef<HTMLInputElement>(null), secret = useRef<HTMLInputElement>(null), hand = useRef<HTMLTextAreaElement>(null), told = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (next?.to === "field") retype(field.current); else if (next) told.current?.focus(); }, [next]);
  const misread = () => (hosted && asking && (env.trim() || !stored) ? understand(env).wrong : undefined), refuse = (why: string) => { looking.setError(why); setNext({ to: "field" }); };
  // What is read now is where a change starts, and with another address the choices so far. A new connection starts from what its own tables suggest, unless somebody chose already and only signs in to the same database as another user.
  const kept = useRef<{ mapping?: Mapping; at?: string }>({ mapping: source?.mapping });
  const look = (start?: Mapping, pressed = true) => {
    const wrong = misread(), { mapping, at } = kept.current, from = start ?? (source || (at && sameDatabase(at, placeText(env))) ? mapping : undefined);
    if (wrong) return refuse(wrong);
    looking.act(() => lookAtSource(siteId, source?.id ?? null, env), result => { setFound(result); setDraft(prepare(result, from ?? result.former)); setText(undefined); setAnswer(undefined); setAsking(false); if (pressed) setNext({ to: "told" }); }, refuse);
  };
  useEffect(() => { if (source && !asking) look(undefined, false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (next: string) => { if (draft) kept.current = { mapping: mappingOf(draft), at: hosted ? placeText(env) : undefined }; setEnv(next); setFound(undefined); setDraft(undefined); setError(undefined); };
  const preview = () => { const wrong = misread(), open = text === undefined && draft && unfinished(draft); if (wrong) refuse(wrong); else if (open) setError(open); else test(); };
  const test = (asked = written) => act(() => testSource(siteId, { id: source?.id, url_env: env, mapping: asked }), async result => {
    setAnswer({ ...result, of: `${env}\n${asked}`, mapping: JSON.parse(asked) });
    if (result.check.user) setAsking(false);
    if (result.check.mighty && !result.check.reader) setUser(now => ({ ...now, ours: true }));
    // With the right to read, the lists can show what a column holds.
    if (answer?.check.denied && !result.check.denied && draft && text === undefined) { const next = await lookAtSource(siteId, source?.id ?? null, env).catch(() => undefined); if (next?.ok) { setFound(next); setDraft(now => now && prepare(next, mappingOf(now))); } }
  });
  /** From here on the user signs in that the SQL has made. As long as that does not work, everything stays as it was. */
  const change = () => {
    const { check, login } = answer!, own = hasOwn(check, user), next = asReader(env, own ? user.typed : user.made);
    act(() => testSource(siteId, { id: source?.id, url_env: next, mapping: written }), result => {
      if (!result.check.user) { setError(`${login} cannot sign in${own ? "" : " yet"}. ${result.check.problems[0] ?? ""} ${own ? "If nobody knows its password any more, say so above and run the SQL." : "If the SQL above has not run, run it first."}`); return own ? retype(secret.current) : undefined; }
      setEnv(next); setAnswer({ ...result, of: `${next}\n${written}`, mapping: answer!.mapping });
    });
  };
  /** Goes on with what was written by hand, or says at the text what is wrong with it. */
  const byHand = (then: (mapping: Mapping) => void) => { const { mapping, wrong } = read(written); setOdd(wrong); if (mapping) then(mapping); else hand.current?.focus(); };
  /** Also for the lines that are off, so that one which is ticked later begins on the same day. */
  const begin = (day: string | null) => {
    if (text !== undefined || !draft) return byHand(mapping => { const begun = write(startFrom(mapping, day)); setText(begun); test(begun); });
    const { events = [], leads = [] } = startFrom({ events: draft.events.map(item => item.stream), leads: draft.leads.map(item => item.stream) }, day), begun = { ...draft, events: draft.events.map((item, i) => ({ ...item, stream: events[i] })), leads: draft.leads.map((item, i) => ({ ...item, stream: leads[i] })) };
    setDraft(begun); test(write(mappingOf(begun)));
  };
  const seen = useRef<HTMLDivElement>(null);
  // The button is below everything, and what it shows starts above it.
  useEffect(() => { if (answer) seen.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [answer]);
  const save = () => act(() => saveSource(siteId, source?.id ?? null, { name, url_env: env, mapping: written, forget }), () => { toast(source ? "Changes saved" : "Database connected", hosted ? undefined : "Reading it now, and every few minutes from here on."); onDone?.(true); if (!source) document.getElementById("content")?.focus({ preventScroll: true }); });
  // As long as nobody has changed the text, the form is still there as it was, also when it is not finished.
  const asForm = () => { if (draft && written === write(mappingOf(draft))) setText(undefined); else byHand(mapping => { setDraft(prepare(found!, mapping)); setText(undefined); }); };
  return <form className={ui.stack} onSubmit={event => { event.preventDefault(); if (!written) look(); else if (ready) save(); else if (making) change(); else preview(); }}>
    <div className={cx(ui.card, ui.form)}>
      {hosted && (asking ? <AddressField input={field} autoFocus={opened} value={env} onChange={next => { setEnv(next); looking.setError(undefined); }} kept={stored} ip={ip} error={looking.error} />
        : <div className={ui.stack} style={{ gap: 6 }}><span className={ui.legend}>Address</span><div className={ui.address}><span>{env ? placeText(env) : stored}</span><Button variant="ghost" size="sm" aria-label="Change the address" disabled={busy || looking.busy} onClick={() => { move(env); looking.setError(undefined); setAsking(true); setNext({ to: "field" }); }}>Change</Button></div></div>)}
      {(!asking || !!written) && <div className={ui.fields}><Input label="Name" autoFocus={!hosted && opened} value={name} onChange={event => setName(event.target.value)} maxLength={60} required />
        {!hosted && <Select label="Address from" value={env} options={choices.map(value => ({ value, label: value }))} onValueChange={move} description="The address stays on the server and is never shown." />}</div>}
      {!(hosted && asking) && looking.error && <Alert tone="danger" title={looking.error} />}
      <div className={ui.row}>{!found && <Button type={written ? "button" : "submit"} variant={written ? "secondary" : "primary"} loading={looking.busy} onClick={written ? () => byHand(look) : undefined}>Look at the tables</Button>}
        {found && <span ref={told} tabIndex={-1} style={{ outline: "none" }} className={ui.hint} role="status">{found.tables.length ? <>{count(found.tables.length)} {found.tables.length === 1 ? "table" : "tables"} found{found.cut && ", the largest ones"}. {source ? "What you read now is ticked." : found.former ? "You read this database before, so what you read then is ticked. What it left in your reports does not count twice." : "What looks useful is ticked."} Nothing is copied before you {source ? "save" : "connect"}.</> : "This database has no tables of its own yet."}</span>}
        {!found && text === undefined && <Button variant="ghost" onClick={() => setText(kept.current.mapping ? write(kept.current.mapping) : "")}>{source ? "Edit as text" : "Paste a mapping"}</Button>}
        {!written && onDone && <Button variant="ghost" onClick={() => onDone()}>Cancel</Button>}
        {hosted && <Patience busy={looking.busy}>A large database can take up to a minute.</Patience>}</div>
    </div>
    {text !== undefined ? <div className={cx(ui.card, ui.form)}><Textarea ref={hand} label="Mapping" autoFocus value={text} onChange={event => { setText(event.target.value); setOdd(undefined); }} rows={20} spellCheck={false} placeholder='{ "accounts": [...], "subscriptions": [...], "events": [...], "leads": [...] }' description="The same choices as JSON. Only the columns named here ever leave your database." error={odd} style={{ fontFamily: "var(--font-code)", fontSize: 13 }} /></div>
      : found && draft && found.tables.length > 0 && <>
        <Customers key={draft.table} {...words} found={found} draft={draft} onChange={accounts => setDraft({ ...draft, accounts })} onChoose={table => setDraft(prepare(found, undefined, table))} />
        <Kinds {...words} found={found} draft={draft} words={answer?.check.words ?? []} onChange={change => setDraft({ ...draft, ...change })} /></>}
    {answer && written && <div ref={seen} className={ui.seen}><Preview {...words} answer={answer} tables={found?.tables ?? []} stale={!fresh} /></div>}
    {hosted && written && answer?.check.ok && <Beginning past={answer.check.past} from={startOf(answer.mapping)} plan={plan} busy={busy} stale={!fresh} onStart={begin} />}
    {before && ready && <Changes before={before} after={answer.mapping} moved={!!source && (hosted ? !!env && !sameDatabase(placeText(env), stored ?? "") : env !== source.url_env)} noun={words.noun} keeps={keeps} forget={forget} onForget={setForget} />}
    {fresh && (making ? <ReaderSteps check={answer.check} grants={answer.grants} user={user} onChange={next => { setUser(next); setError(undefined); }} input={secret} />
      : hosted && answer.check.mighty ? <Alert tone="warning" title={`${answer.check.user} can change your data now`}>It could only read when you connected this database. Take that right away from it again, or change the address above to that of a user who can only read.</Alert>
      : <Rights answer={answer} variable={env} />)}
    {error && <Alert tone="danger" title={error} />}
    {written && <div className={cx(ui.row, ui.between)}><div className={ui.row}><Button type="submit" loading={busy}>{ready ? (source ? "Save changes" : "Connect database") : making ? (answer.check.reader && !user.ours ? "Check this user" : "Check the new user") : answer ? "Preview again" : "Preview what is read"}</Button>{onDone && <Button variant="secondary" disabled={busy} onClick={() => onDone()}>Cancel</Button>}{hosted && <Patience busy={busy}>Counting the rows of a large database can take two minutes.</Patience>}</div>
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
