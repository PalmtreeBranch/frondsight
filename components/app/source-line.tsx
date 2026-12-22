"use client";
import { Cancel01Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Select } from "@/components/arc/select/select";
import type { Column, Table } from "@/lib/sync/catalog.ts";
import type { AccountStream, EventStream, Where, WhereOp } from "@/lib/sync/mapping.ts";
import { amountColumns, atTime, currencyColumns, dateColumns, keepable, linkColumns, moneyFrom, nameColumns, testColumns } from "@/lib/sync/suggest.ts";
import { isOpen, plainTable } from "@/lib/sync/words.ts";
import { ui } from "./ui";

/** A choice in a list has to have a value, also the one that means nothing. */
const NONE = "*";
const named = (column: Column) => ({ value: column.name, label: column.name });
/** What is chosen now stays in the list, also when it would not be proposed. */
const withChosen = (options: { value: string; label: string }[], value?: string) => (!value || options.some(option => option.value === value) ? options : [...options, { value, label: value }]);

/** Which columns go along with every row. What names a person, ids and free text are never on this list. */
export function Keep({ legend, table, stream, onChange }: { legend: string; table: Table; stream: AccountStream | EventStream; onChange: (props: Record<string, string> | undefined) => void }) {
  const props = stream.props ?? {}, taken = [stream.account, "user" in stream ? stream.user : undefined, "revenue" in stream ? stream.revenue?.amount : undefined], offered = keepable(table, taken);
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

/** Everything about one event that can be read from a table. */
export function LineFields({ stream, table, noun, currency, onChange }: { stream: EventStream; table: Table; noun: string; currency: string; onChange: (next: EventStream) => void }) {
  const set = (change: Partial<EventStream>) => onChange({ ...stream, ...change }), column = typeof stream.event === "string" ? undefined : stream.event.column, prefix = typeof stream.event === "string" ? "" : stream.event.prefix ?? "";
  const names = nameColumns(table), dates = dateColumns(table), links = linkColumns(table).map(named), amounts = amountColumns(table), money = stream.revenue, own = money && typeof money.currency === "object" ? money.currency.column : undefined;
  // The condition that comes with the date is said by the date itself.
  const isMoment = (item: Where) => item.op === "not_null" && item.column === stream.time, moment = (stream.where ?? []).filter(isMoment), only = (stream.where ?? []).filter(item => !isMoment(item));
  const way = stream.through?.length ? `${stream.account}, through ${stream.through.map(hop => plainTable(hop.table)).join(" and ")}` : undefined;
  return <div className={ui.lineBody}>
    <div className={ui.fields}>
      {(names.length > 0 || column) && <Select label="Name" value={column ?? NONE} options={[{ value: NONE, label: "The same for every row" }, ...withChosen(names.map(item => ({ value: item.name, label: `Taken from ${item.name}` })), column)]} onValueChange={next => set({ event: next === NONE ? `${plainTable(stream.table).split(".").pop()}_created`.toLowerCase() : { column: next } })} />}
      {column ? <Input label="Written in front of every name" value={prefix} placeholder="Nothing" maxLength={40} onChange={event => set({ event: { column, ...(event.target.value ? { prefix: event.target.value } : {}) } })} /> : <Input label="Event name" value={stream.event as string} maxLength={80} autoCapitalize="none" spellCheck={false} onChange={event => set({ event: event.target.value })} required />}
      <Select label="When it happened" value={stream.time} options={withChosen(dates.map(named), stream.time)} onValueChange={next => onChange(atTime(stream, table, next))} />
      <Select label={`Column with the ${noun}`} value={way ? "way" : stream.account ?? NONE} options={[...(way ? [{ value: "way", label: way }] : []), { value: NONE, label: "None" }, ...withChosen(links, way ? undefined : stream.account)]} onValueChange={next => { if (next !== "way") set({ account: next === NONE ? undefined : next, through: undefined }); }} />
      <Select label="Column with the person" value={stream.user ?? NONE} options={[{ value: NONE, label: "None" }, ...withChosen(links, stream.user)]} onValueChange={next => set({ user: next === NONE ? undefined : next })} />
      {(amounts.length > 0 || money) && <Select label="Money" value={money?.amount ?? NONE} options={[{ value: NONE, label: "Not revenue" }, ...withChosen(amounts.map(named), money?.amount)]} onValueChange={next => set({ revenue: next === NONE ? undefined : moneyFrom(table, table.columns.find(item => item.name === next)!, currency) })} />}
      {money && <Select label="Currency" value={own ?? NONE} options={[{ value: NONE, label: `Always ${typeof money.currency === "string" ? money.currency : currency}` }, ...withChosen(currencyColumns(table).map(item => ({ value: item.name, label: `Taken from ${item.name}` })), own)]} onValueChange={next => set({ revenue: { ...money, currency: next === NONE ? currency : { column: next } } })} />}
    </div>
    {money && <Checkbox label="The amount is in cents or öre" description="100 then counts as 1.00." checked={(money.divide_by ?? 1) === 100} onCheckedChange={on => set({ revenue: { ...money, divide_by: on === true ? 100 : undefined } })} />}
    <Only table={table} time={stream.time} where={only} onChange={next => { const where = [...moment, ...next]; set({ where: where.length ? where : undefined }); }} />
    <Keep legend="Keep with every event" table={table} stream={stream} onChange={props => set({ props })} />
  </div>;
}

/** Any table that leads to a customer can be followed, also one that no suggestion was made for. */
export function AddLine({ options, onAdd }: { options: { value: string; label: string; detail?: string; disabled?: boolean }[]; onAdd: (table: string) => void }) {
  return <Combobox key={options.length} label="Follow another table" options={options} value="" placeholder="Pick a table" onValueChange={onAdd} />;
}
