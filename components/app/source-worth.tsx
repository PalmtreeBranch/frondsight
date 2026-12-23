"use client";
import { useRef, useState } from "react";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { count } from "@/lib/format.ts";
import { STATUS } from "@/lib/names.ts";
import type { Column, Table } from "@/lib/sync/catalog.ts";
import type { SourceCheck, Word, Worded } from "@/lib/sync/check.ts";
import { amountColumns, currencyColumns, dateColumns } from "@/lib/sync/columns.ts";
import { columnIn, plansColumn, priceColumn, type Means, type SubscriptionStream } from "@/lib/sync/mapping.ts";
import { tableOf } from "@/lib/sync/names.ts";
import { intervalColumns, planColumns, plansOf, pricedBy, statusColumns, theirIdColumns, theirKey } from "@/lib/sync/offers.ts";
import { intervalIn, ONCE, statusIn } from "@/lib/sync/worth.ts";
import { plainTable } from "@/lib/sync/words.ts";
import { ColumnSelect, Keep, named, Only, OwnerSelect, withChosen, type Option } from "./source-line";
import { ui } from "./ui";

/** Somebody may write 49,50 or 1 200. */
const numberIn = (text: string) => { const value = Number(text.replace(/\s/g, "").replace(",", ".")); return text.trim() && Number.isFinite(value) && value >= 0 ? value : undefined; };
function Price({ label, value, onChange }: { label: string; value: number | undefined; onChange: (value: number | undefined) => void }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  return <Input label={label} value={text} inputMode="decimal" autoComplete="off" placeholder="0" error={text.trim() && numberIn(text) === undefined ? "Write a number, such as 49 or 49.50." : undefined} onChange={event => { setText(event.target.value); onChange(numberIn(event.target.value)); }} />;
}

const EACH = "*each", FLAT = "*flat", PLANS = plansColumn("");
const MEANS: { value: Means; label: string }[] = [...Object.entries(STATUS).map(([value, label]) => ({ value: value as Means, label })), { value: "skip", label: "Not a subscription" }];
const PERIODS: Option[] = [{ value: "month", label: "Every month" }, { value: "3 months", label: "Every 3 months" }, { value: "6 months", label: "Every 6 months" }, { value: "year", label: "Every year" }, { value: "week", label: "Every week" }];
const LAST = [["trial_ends", "Free trial until"], ["paid_from", "First paid day", "When it is not the first day, and not the end of a trial."], ["canceled", "Canceled on", "The day the customer said no."], ["ends", "Will end on", "The last day, known beforehand."], ["ended", "Ended on"]] as const;

/** What each word in a column stands for. Those that nobody can place come first, because their rows are left out. */
function Meanings<T extends string>({ legend, list, options, means, understood, onChange }: { legend: string; list: Omit<Word, "rows">[] & { rows?: number }[]; options: { value: T; label: string }[]; means: Record<string, T> | undefined; /** What a word is taken for when nothing is said about it. */ understood: (word: string) => T | undefined; onChange: (means: Record<string, T> | undefined) => void }) {
  if (!list.length) return null;
  const set = (word: string, next: T) => { const { [word]: _, ...rest } = means ?? {}, all = next === understood(word) ? rest : { ...rest, [word]: next }; onChange(Object.keys(all).length ? all as Record<string, T> : undefined); };
  return <div role="group" aria-label={legend}><p className={ui.legend}>{legend}</p><div className={ui.fields} style={{ paddingTop: 12 }}>
    {[...list].sort((a, b) => Number(!!understood(a.word)) - Number(!!understood(b.word))).map(({ word, rows }) => <Select key={word} label={word} description={rows === undefined ? undefined : `${count(rows)} ${rows === 1 ? "row" : "rows"}`} value={means?.[word] ?? understood(word) ?? ""} placeholder="Say what it means" options={withChosen(options, means?.[word] ?? understood(word))} onValueChange={next => set(word, next as T)} />)}
  </div></div>;
}

/** What a row says about a subscription: what it costs, since when it runs, and how it is right now. */
export function SubscriptionFields({ stream, table, tables, words, noun, currency, onChange }: { stream: SubscriptionStream; table: Table; tables: Table[]; words: SourceCheck["words"]; noun: string; currency: string; onChange: (next: SubscriptionStream) => void }) {
  const found = stream.plans ? { column: stream.plans.column, table: tableOf(tables, stream.plans.table), id: stream.plans.id } : plansOf(table, tables), plans = found?.table && { ...found, table: found.table };
  // The way to the plans is only read when a column of them is.
  const set = (change: Partial<SubscriptionStream>) => { const next = { ...stream, ...change }, used = [next.plan, priceColumn(next), columnIn(next.currency), columnIn(next.interval)].some(column => column?.startsWith(PLANS)); onChange({ ...next, plans: used ? next.plans ?? (plans && { column: plans.column, table: plans.table.name, id: plans.id }) : undefined }); };
  /** A column of the row itself can do the job, or one of the plan that it points to. */
  const both = (pick: (table: Table, isPlans?: boolean) => Column[], text = (name: string) => name): Option[] => [...pick(table).map(column => ({ value: column.name, label: text(column.name) })), ...(plans ? pick(plans.table, true).map(column => ({ value: PLANS + column.name, label: text(`${column.name} from ${plainTable(plans.table.name)}`) })) : [])];
  const columnOf = (name: string | undefined) => (name?.startsWith(PLANS) ? plans?.table.columns.find(column => column.name === name.slice(PLANS.length)) : table.columns.find(column => column.name === name));
  /** The words that were counted, or those that were seen when the tables were looked up. One that was given a meaning before stays. */
  const wordsOf = (about: Worded, column: string | undefined, own: object | undefined): Omit<Word, "rows">[] & { rows?: number }[] => { const seen = words.find(item => item.about === about && item.column === column)?.list ?? (columnOf(column)?.type === "boolean" ? ["true", "false"] : columnOf(column)?.values ?? []).map(word => ({ word })); return [...seen, ...Object.keys(own ?? {}).filter(word => !seen.some(item => item.word === word)).map(word => ({ word }))]; };

  const { amount, prices, interval, status } = stream, typed = useRef({ prices, amount: typeof amount === "number" ? amount : 0 });
  if (prices) typed.current.prices = prices; if (typeof amount === "number") typed.current.amount = amount;
  const cost = (next: string) => {
    const { prices: _, amount: __, divide_by: ___, ...rest } = stream, none = { prices: undefined, amount: undefined, divide_by: undefined };
    if (next === EACH) return set({ ...none, prices: typed.current.prices ?? {}, plan: rest.plan ?? both(planColumns)[0]?.value });
    if (next === FLAT) return set({ ...none, amount: typed.current.amount });
    const inPlans = next.startsWith(PLANS);
    set({ ...none, currency: undefined, ...pricedBy(inPlans ? plans!.table : table, columnOf(next)!, currency, column => (inPlans ? PLANS + column : column)) });
  };
  const each = wordsOf("plan", stream.plan, prices), periods = typeof interval === "object" && !prices ? wordsOf("interval", interval.column, interval.means).filter(({ word }) => interval.means?.[word] || !intervalIn(word)) : [], fixed = typeof stream.currency === "string" ? stream.currency : undefined;
  const dates = dateColumns(table).map(named), customers = theirIdColumns(table).map(named), subscriptions = [...customers, ...theirKey(table).map(named)], canPrice = !!stream.plan || both(planColumns).length > 0;
  return <div className={ui.lineBody}>
    <div className={ui.fields}>
      <OwnerSelect label={`Column with the ${noun}`} stream={stream} table={table} required onChange={change => set(change as Pick<SubscriptionStream, "account" | "through">)} />
      <ColumnSelect label="Plan" value={stream.plan} options={both(planColumns)} onChange={plan => set({ plan, ...(plan || !prices ? {} : { prices: undefined }) })} />
      <Select label="What it costs" value={prices ? EACH : typeof amount === "number" ? FLAT : amount ?? ""} placeholder="Pick a column, or write it down" options={withChosen([...both(amountColumns), ...(canPrice ? [{ value: EACH, label: "Written down for each plan" }] : []), { value: FLAT, label: "The same for all of them" }], typeof amount === "string" ? amount : undefined)} onValueChange={cost} />
      {typeof amount === "number" && <Price label="Price" value={amount || undefined} onChange={value => set({ amount: value ?? 0 })} />}
      {!prices && <Select label="Paid" value={typeof interval === "object" ? interval.column : `=${interval ?? "month"}`} options={withChosen([...PERIODS.map(({ value, label }) => ({ value: `=${value}`, label })), ...both(intervalColumns, name => `As ${name} says`)], typeof interval === "object" ? interval.column : `=${interval ?? "month"}`)} onValueChange={next => set({ interval: next === "=month" ? undefined : next.startsWith("=") ? next.slice(1) : { column: next } })} />}
      {(!prices || stream.quantity) && <ColumnSelect label="Times" value={stream.quantity} none="Nothing, it is the whole price" options={amountColumns(table).filter(column => column.name !== amount).map(named)} description={stream.quantity ? "The price is for one of them." : undefined} onChange={quantity => set({ quantity })} />}
      {(both(currencyColumns).length > 0 || fixed) && <Select label="Currency" value={columnIn(stream.currency) ?? `=${fixed ?? currency}`} options={withChosen([...new Set([currency, ...(fixed ? [fixed] : [])])].map(code => ({ value: `=${code}`, label: `Always ${code}` })).concat(both(currencyColumns, name => `Taken from ${name}`)), columnIn(stream.currency))} onValueChange={next => set({ currency: next === `=${currency}` ? undefined : next.startsWith("=") ? next.slice(1) : { column: next } })} />}
    </div>
    {typeof amount === "string" && <Checkbox label="The price is in cents or öre" description="100 then counts as 1.00." checked={(stream.divide_by ?? 1) === 100} onCheckedChange={on => set({ divide_by: on === true ? 100 : undefined })} />}
    {prices && <div role="group" aria-label="What each plan costs a month"><p className={ui.legend}>What each plan costs a month, in {fixed ?? currency}</p>
      {each.length ? <div className={ui.fields} style={{ paddingTop: 12 }}>{each.map(({ word }) => <Price key={word} label={word} value={prices[word]} onChange={value => { const { [word]: _, ...rest } = prices; set({ prices: value === undefined ? rest : { ...rest, [word]: value } }); }} />)}</div> : <p className={ui.hint}>Preview once, and every plan shows up here.</p>}</div>}
    <Meanings legend="How long a period is" list={periods} options={[...PERIODS, { value: ONCE, label: "Paid once, no subscription" }]} means={typeof interval === "object" ? interval.means : undefined} understood={word => intervalIn(word)} onChange={means => set({ interval: { column: (interval as { column: string }).column, ...(means ? { means } : {}) } })} />

    <div role="group" aria-label="From when until when" className={ui.stack}><p className={ui.legend}>From when until when</p><div className={ui.fields}>
      <Select label="First day" value={stream.started} options={withChosen(dates, stream.started)} onValueChange={started => set({ started })} />
      {LAST.map(([key, label, description]) => <ColumnSelect key={key} label={label} description={description} value={stream[key]} options={dates} onChange={next => set({ [key]: next })} />)}
    </div></div>

    <div role="group" aria-label="How it is right now" className={ui.stack}><p className={ui.legend}>How it is right now</p>
      <div className={ui.fields}><ColumnSelect label="Status" value={status?.column} none="The dates say it" options={statusColumns(table).map(named)} onChange={column => set({ status: column ? { column } : undefined })} /></div>
      {status && <Meanings legend={`What the words in ${status.column} mean`} list={wordsOf("status", status.column, status.means)} options={MEANS} means={status.means} understood={word => statusIn(word)} onChange={means => set({ status: { column: status.column, ...(means ? { means } : {}) } })} />}</div>

    {(subscriptions.length > 0 || stream.stripe_subscription || stream.stripe_customer) && <details className={ui.more} open={!!(stream.stripe_subscription || stream.stripe_customer) || undefined}><summary className={ui.link}>The same subscription at your payment provider</summary><div className={ui.stack} style={{ paddingTop: 12 }}>
      <p className={ui.hint}>Once Stripe, Polar or another provider is connected as well, a row that names its subscription there counts once. The provider then says what it costs, and this table whose it is.</p>
      <div className={ui.fields}><ColumnSelect label="Id of the subscription" value={stream.stripe_subscription} options={subscriptions} onChange={next => set({ stripe_subscription: next })} /><ColumnSelect label="Id of the customer" value={stream.stripe_customer} options={customers} onChange={next => set({ stripe_customer: next })} /></div></div></details>}
    <Only table={table} time={stream.started} where={stream.where ?? []} onChange={where => set({ where: where.length ? where : undefined })} />
    <Keep legend="Keep with every subscription" table={table} line={{ kind: "subscriptions", stream }} onChange={props => set({ props })} />
  </div>;
}
