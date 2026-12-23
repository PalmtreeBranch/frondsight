/** What a column can be used for: something to keep, a date, money, the way to a customer. Runs in the browser too. */
import { namesPerson } from "../ingest/privacy.ts";
import type { Column, Table } from "./catalog.ts";
import type { AccountStream, EventStream } from "./mapping.ts";
import { by, CHANGED, CREATED, isNumber, isText, isTime, NAMED_BY, snake, USER_IDS } from "./names.ts";

/* What to keep about a row */

const LIKELY = /(^|_)(plan|plan_key|plan_name|tier|package|status|type|kind|category|industry|sector|segment|size|country|country_code|region|language|lang|locale|source|channel|interval|cycle|seats|role|level|stage|platform|method|reason|outcome|result|classification|direction|duration|duration_sec|duration_seconds|duration_minutes|seconds|minutes|quantity|party_size|rating|score|trial|provenance|goal|variant|environment)$/;
const FREE = /(^|_)(title|subject|description|summary|details?|text|html|markdown|bio|url|uri|link|image|avatar|logo|photo|file|filename|path|slug|domain|website|host|hostname|agent|user_agent|hash|signature|salt|checksum|etag|fingerprint|cursor|payload|data|metadata|meta|query|prompt|street|city|zip|zipcode|postal_code|postcode|lat|lng|latitude|longitude|owner|contact|reference|ref|external|sku|code|number|error|stack|config|settings|label|value|color|timezone|tz|headline|quote|reply|answer|question|transcription|recording)$/;
const NOTHING_IN_COMMON = /(^|_)(id|uuid|guid|sid|position|sort|order|sort_order|version|revision|retries|attempts|priority)$/;

export interface Keepable { column: string; key: string; likely: boolean; values?: string[] }
/** The columns that can become a property. What names a person, an id and free text is never offered. */
export function keepable(table: Table, taken: (string | undefined)[] = []): Keepable[] {
  const linked = new Set([...table.refs.map(ref => ref.column), ...(table.key ?? []), ...taken]);
  return table.columns.filter(column => {
    const name = snake(column.name);
    return !linked.has(column.name) && (column.type === "boolean" || isNumber(column) || isText(column)) && !NOTHING_IN_COMMON.test(name) && !FREE.test(name) && !namesPerson(name) && !/^(utm_|stripe_|is_deleted|deleted)/.test(name) && !/(_id|_token|_key|_secret|_url|_count_cache)$/.test(name.replace(/_?plan_key$/, ""));
  }).map(column => {
    const name = snake(column.name), many = isText(column) && !column.values && (column.spread ?? 0) > 60;
    return { column: column.name, key: name, likely: !many && (LIKELY.test(name) || (column.type === "boolean" && /^(is|has)_/.test(name) && !/^is_(demo|test|internal|active|admin|staff|superuser|verified|public|private|default|primary|visible|hidden|archived)$/.test(name))), ...(column.values?.length ? { values: column.values } : {}) };
  });
}
export const keep = (table: Table, taken: (string | undefined)[], most: number) => { const found = keepable(table, taken).filter(item => item.likely).slice(0, most); return found.length ? { props: Object.fromEntries(found.map(item => [item.key, item.column])) } : {}; };

/**
 * The changes since last time are found by a date. Without an index that is a full read, which a small table can take. One that
 * a row can leave empty often stays that way until its first change, so the day the row was added stands in for it.
 */
export function cursorOf(table: Table, time?: Column): string | string[] | undefined {
  const changed = by(table, CHANGED, isTime), large = (table.rows ?? 0) > 100_000;
  if (!changed || (large && !changed.indexed && time?.indexed)) return time?.name;
  if (!changed.empty) return changed.name;
  const added = by(table, CREATED, column => isTime(column) && column !== changed) ?? time;
  return added && added !== changed ? [changed.name, added.name] : time?.name;
}
export const one = (key: string[]) => (key.length === 1 ? key[0] : key);

/** Two real currencies are also words that end a name: "amount_all" and "price_top". */
const CODES = new Set(Intl.supportedValuesOf("currency").filter(code => code !== "ALL" && code !== "TOP"));
/** The currency in a name such as "amount_sek". */
export const currencyNamed = (name: string): string | undefined => { const code = name.match(/_([a-z]{3})$/)?.[1].toUpperCase(); return code && CODES.has(code) ? code : undefined; };

/** The amount in a column, and whether it is written in cents. Whole numbers next to an id from Stripe or another provider that counts in them, or named the way Stripe does, are. One that is named after its currency is not. */
export function moneyFrom(table: Table, amount: Column, currency: string): NonNullable<EventStream["revenue"]> {
  const name = snake(amount.name), own = by(table, ["currency", "currency_code"], isText), named = currencyNamed(name);
  const cents = /cents|_ore$|minor|pence/.test(name) || (!named && /^(smallint|integer|bigint)/.test(amount.type) && (/^amount_(paid|total|due)$/.test(name) || table.columns.some(column => /^(stripe|polar|paddle|dodo|dodopayments|creem)_/.test(snake(column.name)))));
  return { amount: amount.name, currency: own ? { column: own.name } : named ?? currency, ...(cents ? { divide_by: 100 } : {}) };
}

/** Where a customer came from, when the product wrote it down itself. */
export function cameFrom(table: Table): Pick<AccountStream, "attribution"> {
  const parts = { utm_source: ["utm_source"], utm_medium: ["utm_medium"], utm_campaign: ["utm_campaign"], referrer: ["referrer", "referer", "initial_referrer", "referrer_url", "http_referrer"], landing_path: ["landing_path", "landing_page", "landing_url", "first_page", "entry_page"] };
  const found = Object.entries(parts).flatMap(([key, names]) => { const column = by(table, names, isText); return column ? [[key, column.name]] : []; });
  return found.some(([key]) => key !== "landing_path") ? { attribution: Object.fromEntries(found) } : {};
}

/* What the form offers */

export const dateColumns = (table: Table) => table.columns.filter(column => column.allowed && isTime(column));
export const currencyColumns = (table: Table) => table.columns.filter(column => isText(column) && /(^|_)currency(_code)?$/.test(snake(column.name)));
/** Columns that say what kind of thing happened, so every row can have a name of its own. */
export const nameColumns = (table: Table) => table.columns.filter(column => isText(column) && (!!column.values?.length || NAMED_BY.includes(snake(column.name))));
/** Columns that could name a customer or a person. */
export const linkColumns = (table: Table) => table.columns.filter(column => /^(uuid|text|character varying|character|smallint|integer|bigint|citext)$/.test(column.type) && (table.refs.some(ref => ref.column === column.name) || /(^|_)(id|uuid|guid|key|slug)$/.test(snake(column.name)) || USER_IDS.includes(snake(column.name))));
/** Columns that a row can be picked by, first the ones that say what kind of row it is, and the ids last. */
export const testColumns = (table: Table) => {
  const rank = (column: Column) => (column.values?.length ? 0 : column.type === "boolean" ? 1 : table.key?.includes(column.name) || table.refs.some(ref => ref.column === column.name) || /(^|_)(id|uuid|guid)$/.test(snake(column.name)) ? 4 : isText(column) || isNumber(column) ? 2 : 3);
  return table.columns.filter(column => column.type === "boolean" || isTime(column) || isNumber(column) || isText(column) || /^uuid$/.test(column.type)).sort((a, b) => rank(a) - rank(b));
};
/** Numbers that could be money: anything but an id. */
export const amountColumns = (table: Table) => table.columns.filter(column => isNumber(column) && !NOTHING_IN_COMMON.test(snake(column.name)) && !/_id$/.test(snake(column.name)) && !table.key?.includes(column.name) && !table.refs.some(ref => ref.column === column.name));
