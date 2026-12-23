"use client";
import { useState } from "react";
import { Cancel01Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Select } from "@/components/arc/select/select";
import { namesPerson } from "@/lib/ingest/privacy.ts";
import type { Column, Table } from "@/lib/sync/catalog.ts";
import { amountColumns, currencyColumns, dateColumns, keepable, linkColumns, moneyFrom, nameColumns, testColumns } from "@/lib/sync/columns.ts";
import { columnsOf, type EventStream, type Hop, type LeadStream, type Line, type Where, type WhereOp } from "@/lib/sync/mapping.ts";
import { isText, snake } from "@/lib/sync/names.ts";
import { statusColumns } from "@/lib/sync/offers.ts";
import { atTime } from "@/lib/sync/suggest.ts";
import { isOpen, listed, plainTable } from "@/lib/sync/words.ts";
import { ui } from "./ui";

/** A choice in a list has to have a value, also the one that means nothing. */
const NONE = "*";
export interface Option { value: string; label: string }
export const named = (column: Column): Option => ({ value: column.name, label: column.name });
/** What is chosen now stays in the list, also when it would not be proposed. */
export const withChosen = (options: Option[], value?: string): Option[] => (!value || options.some(option => option.value === value) ? options : [...options, { value, label: value }]);
/** Columns with a word in them that says nothing about who somebody is. */
export const plainText = (table: Table) => table.columns.filter(column => isText(column) && !namesPerson(snake(column.name)));

/** The column that does one job in a line. `none` says what it means that there is no such column. */
export function ColumnSelect({ label, value, options, none = "None", description, onChange }: { label: string; value?: string; options: Option[]; none?: string; description?: string; onChange: (column: string | undefined) => void }) {
  return <Select label={label} description={description} value={value ?? NONE} options={[{ value: NONE, label: none }, ...withChosen(options, value)]} onValueChange={next => onChange(next === NONE ? undefined : next)} />;
}

/** Whose a row is. The way there through other tables is a choice like any column, and does not get lost after another one was tried. */
export function OwnerSelect({ stream, table, label, required, onChange }: { stream: { account?: string; through?: Hop[] }; table: Table; label: string; required?: boolean; onChange: (change: { account?: string; through?: Hop[] }) => void }) {
  const [way] = useState(stream.through?.length ? { account: stream.account, through: stream.through } : undefined), links = linkColumns(table).map(named), now = stream.through?.length ? "way" : stream.account;
  return <Select label={label} value={now ?? (required ? "" : NONE)} placeholder="Pick a column" options={[...(way ? [{ value: "way", label: `${way.account}, through ${listed(way.through.map(hop => plainTable(hop.table)), "and")}` }] : []), ...(required ? [] : [{ value: NONE, label: "None" }]), ...withChosen(links, stream.through?.length ? undefined : stream.account)]}
    onValueChange={next => onChange(next === "way" ? way! : { account: next === NONE ? undefined : next, through: undefined })} />;
}

/** Which columns go along with every row. What names a person, ids and free text are never on this list. */
export function Keep({ legend, table, line, onChange }: { legend: string; table: Table; line: Line; onChange: (props: Record<string, string> | undefined) => void }) {
  const props = line.stream.props ?? {}, offered = keepable(table, columnsOf({ ...line, stream: { ...line.stream, props: undefined, where: undefined } } as Line));
  const all = [...offered, ...Object.entries(props).filter(([, column]) => !offered.some(item => item.column === column)).map(([key, column]) => ({ column, key, likely: true, values: undefined }))];
  const isOn = (column: string) => Object.values(props).includes(column);
  const set = (column: string, key: string, on: boolean) => { const next = Object.fromEntries(Object.entries(props).filter(([, own]) => own !== column)); if (on) next[key] = column; onChange(Object.keys(next).length ? next : undefined); };
  const row = (item: (typeof all)[number]) => <Checkbox key={item.column} label={item.column} description={item.values?.length ? item.values.slice(0, 4).join(", ") + (item.values.length > 4 ? "…" : "") : undefined} checked={isOn(item.column)} onCheckedChange={on => set(item.column, item.key, on === true)} />;
  const first = all.filter(item => item.likely), rest = all.filter(item => !item.likely);
  if (!all.length) return null;
  return <div role="group" aria-label={legend}><p className={ui.legend}>{legend}</p>
    {first.length > 0 && <div className={ui.checks}>{first.map(row)}</div>}
    {rest.length > 0 && <details className={ui.more}><summary className={ui.link}>{first.length ? `${rest.length} more ${rest.length === 1 ? "column" : "columns"}` : `Choose from ${rest.length} ${rest.length === 1 ? "column" : "columns"}`}</summary><div className={ui.checks}>{rest.map(row)}</div></details>}
  </div>;
}

const IS = [{ value: "is", label: "is" }, { value: "not", label: "is not" }], FILLED = [{ value: "not_null", label: "is filled in" }, { value: "is_null", label: "is empty" }], TESTS = { date: [{ value: "gt", label: "is after" }, { value: "lt", label: "is before" }, ...FILLED], number: [...IS, { value: "gt", label: "is more than" }, { value: "lt", label: "is less than" }, ...FILLED], other: [...IS, ...FILLED] };
const kindOf = (column?: Column) => (/^(timestamp|date)/.test(column?.type ?? "") ? "date" : /^(smallint|integer|bigint|numeric|real|double precision|money)/.test(column?.type ?? "") ? "number" : "other");
const testOf = (op: WhereOp) => (op === "eq" || op === "in" ? "is" : op === "neq" || op === "not_in" ? "not" : op);
const bare = (op: string) => op === "not_null" || op === "is_null";
/** One value is an "eq" and several are an "in". People only say "is". */
const written = (column: string, test: string, values: string[]): Where => (bare(test) ? { column, op: test as WhereOp } : test === "gt" || test === "lt" ? { column, op: test, value: values[0] ?? "" } : values.length === 1 ? { column, op: test === "is" ? "eq" : "neq", value: values[0] } : { column, op: test === "is" ? "in" : "not_in", value: values });
const valuesOf = (where: Where) => (Array.isArray(where.value) ? where.value.map(String) : where.value === undefined || where.value === "" ? [] : [String(where.value)]);

/** Which rows count. A row without its own time never does, so that is no choice. */
export function Only({ table, time, where, onChange }: { table: Table; time: string; where: Where[]; onChange: (where: Where[]) => void }) {
  const columns = testColumns(table), testsOf = (name: string) => { const all = TESTS[kindOf(table.columns.find(own => own.name === name))]; return name === time ? all.filter(option => !bare(option.value)) : all; };
  const set = (i: number, next: Where) => onChange(where.map((item, at) => (at === i ? next : item)));
  return <div role="group" aria-label="Only rows where" className={ui.stack}>{where.length > 0 && <p className={ui.legend}>Only rows where</p>}
    {where.map((item, i) => {
      const column = table.columns.find(own => own.name === item.column), kind = kindOf(column), test = testOf(item.op), values = valuesOf(item), known = column?.type === "boolean" ? ["true", "false"] : column?.values;
      const move = (name: string) => { const tests = testsOf(name); set(i, written(name, tests.some(option => option.value === test) ? test : tests[0].value, [])); };
      return <div key={i} className={ui.stack} style={{ gap: 4 }}><div className={ui.filterRow}>
        <Select label="Column" value={item.column} options={withChosen(columns.map(named), item.column)} onValueChange={move} />
        <Select label="Test" value={test} options={withChosen(testsOf(item.column), test)} onValueChange={next => set(i, written(item.column, next, bare(next) ? [] : values))} />
        {bare(test) || (known?.length && test !== "gt" && test !== "lt") ? <span /> : <Input label="Value" type={kind === "date" ? "date" : "text"} inputMode={kind === "number" ? "decimal" : undefined} value={values.join(", ")} onChange={event => set(i, written(item.column, test, [event.target.value]))} />}
        <Button variant="ghost" size="md" iconOnly aria-label={`Remove the condition on ${item.column}`} onClick={() => onChange(where.filter((_, at) => at !== i))}><Icon icon={Cancel01Icon} /></Button></div>
        {!bare(test) && known && known.length > 0 && test !== "gt" && test !== "lt" && <div className={ui.checks} role="group" aria-label={`Values of ${item.column}`}>{[...new Set([...known, ...values])].map(value => <Checkbox key={value} label={value} checked={values.includes(value)} onCheckedChange={on => set(i, written(item.column, test, on === true ? [...values, value] : values.filter(own => own !== value)))} />)}</div>}
        {isOpen(item) && <p className={ui.hint}>{known?.length ? "Tick at least one value." : "Fill in a value."}</p>}
      </div>;
    })}
    <div><Button variant="ghost" size="sm" disabled={!columns.length} onClick={() => { const next = columns.find(column => column.values?.length) ?? columns[0]; onChange([...where, written(next.name, next.values?.length || next.type === "boolean" ? "is" : "not_null", [])]); }}><Icon icon={PlusSignIcon} />{where.length ? "Add a condition" : "Only count some rows"}</Button></div>
  </div>;
}

/** A name that is the same for every row, or one that every row brings along. */
function NameFields({ table, name, label, plain, max, onChange }: { table: Table; name: string | { column: string; prefix?: string }; label: string; /** What to call them to begin with, once no column says it. */ plain: string; max: number; onChange: (name: string | { column: string; prefix?: string }) => void }) {
  const column = typeof name === "string" ? undefined : name.column, prefix = typeof name === "string" ? "" : name.prefix ?? "", names = nameColumns(table);
  return <>
    {(names.length > 0 || column) && <ColumnSelect label="Name" value={column} none="The same for every row" options={names.map(item => ({ value: item.name, label: `Taken from ${item.name}` }))} onChange={next => onChange(next ? { column: next } : plain)} />}
    {column ? <Input label="Written in front of every name" value={prefix} placeholder="Nothing" maxLength={40} onChange={event => onChange({ column, ...(event.target.value ? { prefix: event.target.value } : {}) })} /> : <Input label={label} value={name as string} maxLength={max} autoCapitalize="none" spellCheck={false} onChange={event => onChange(event.target.value)} required />}
  </>;
}
const wordFor = (table: string) => plainTable(table).split(".").pop()!;

/** Everything about one event that can be read from a table. */
export function EventFields({ stream, table, noun, currency, onChange }: { stream: EventStream; table: Table; noun: string; currency: string; onChange: (next: EventStream) => void }) {
  const set = (change: Partial<EventStream>) => onChange({ ...stream, ...change }), amounts = amountColumns(table), money = stream.revenue, own = money && typeof money.currency === "object" ? money.currency.column : undefined;
  // The condition that comes with the date is said by the date itself.
  const isMoment = (item: Where) => item.op === "not_null" && item.column === stream.time, moment = (stream.where ?? []).filter(isMoment), only = (stream.where ?? []).filter(item => !isMoment(item));
  return <div className={ui.lineBody}>
    <div className={ui.fields}>
      <NameFields table={table} name={stream.event} label="Event name" plain={`${wordFor(stream.table)}_created`.toLowerCase()} max={80} onChange={event => set({ event })} />
      <Select label="When it happened" value={stream.time} options={withChosen(dateColumns(table).map(named), stream.time)} onValueChange={next => onChange(atTime(stream, table, next))} />
      <OwnerSelect label={`Column with the ${noun}`} stream={stream} table={table} onChange={set} />
      <ColumnSelect label="Column with the person" value={stream.user} options={linkColumns(table).map(named)} onChange={user => set({ user })} />
      {(amounts.length > 0 || money) && <ColumnSelect label="Money" value={money?.amount} none="Not revenue" options={amounts.map(named)} onChange={next => set({ revenue: next ? moneyFrom(table, table.columns.find(item => item.name === next)!, currency) : undefined })} />}
      {money && <ColumnSelect label="Currency" value={own} none={`Always ${typeof money.currency === "string" ? money.currency : currency}`} options={currencyColumns(table).map(item => ({ value: item.name, label: `Taken from ${item.name}` }))} onChange={next => set({ revenue: { ...money, currency: next ? { column: next } : currency } })} />}
    </div>
    {money && <Checkbox label="The amount is in cents or öre" description="100 then counts as 1.00." checked={(money.divide_by ?? 1) === 100} onCheckedChange={on => set({ revenue: { ...money, divide_by: on === true ? 100 : undefined } })} />}
    <Only table={table} time={stream.time} where={only} onChange={next => { const where = [...moment, ...next]; set({ where: where.length ? where : undefined }); }} />
    <Keep legend="Keep with every event" table={table} line={{ kind: "events", stream }} onChange={props => set({ props })} />
  </div>;
}

/** Everything about people who asked for something that can be read from a table. Who they are is never offered. */
export function LeadFields({ stream, table, noun, onChange }: { stream: LeadStream; table: Table; noun: string; onChange: (next: LeadStream) => void }) {
  const set = (change: Partial<LeadStream>) => onChange({ ...stream, ...change }), [from] = useState(stream.attribution), texts = plainText(table).map(named), word = wordFor(stream.table).replace(/[_-]+/g, " ");
  return <div className={ui.lineBody}>
    <div className={ui.fields}>
      <NameFields table={table} name={stream.kind} label="What you call them" plain={word.charAt(0).toUpperCase() + word.slice(1)} max={80} onChange={kind => set({ kind })} />
      <Select label="When it came in" value={stream.time} options={withChosen(dateColumns(table).map(named), stream.time)} onValueChange={time => set({ time, ...(stream.cursor === stream.time ? { cursor: time } : {}) })} />
      <OwnerSelect label={`Column with the ${noun} it became`} stream={stream} table={table} onChange={set} />
      <ColumnSelect label="What became of it" value={stream.status} options={statusColumns(table).filter(isText).map(named)} onChange={status => set({ status })} />
      <ColumnSelect label="Column with the visit" value={stream.visit} options={texts} description="What the hidden field in your form sent along. It ties a lead to its visit, so one that the page told of too counts once." onChange={visit => set({ visit })} />
      <ColumnSelect label="Page it was sent from" value={stream.path} options={texts} onChange={path => set({ path })} />
    </div>
    {from && <Checkbox label="Where they came from" description={`Taken from ${listed(Object.values(from), "and")}`} checked={!!stream.attribution} onCheckedChange={on => set({ attribution: on === true ? from : undefined })} />}
    <Only table={table} time={stream.time} where={stream.where ?? []} onChange={where => set({ where: where.length ? where : undefined })} />
    <Keep legend="Keep with every lead" table={table} line={{ kind: "leads", stream }} onChange={props => set({ props })} />
  </div>;
}

/** Any table that fits can be read, also one that no suggestion was made for. */
export function AddLine({ label, options, onAdd }: { label: string; options: { value: string; label: string; detail?: string; disabled?: boolean }[]; onAdd: (table: string) => void }) {
  return <Combobox key={options.length} label={label} options={options} value="" placeholder="Pick a table" onValueChange={onAdd} />;
}
