/** The names of tables and columns, read the way a colleague would. Runs in the browser too, so it only knows the catalog. */
import type { Column, Table } from "./catalog.ts";
import { fullName } from "./mapping.ts";

/** "organizationId", "OrganizationID" and "organization_id" are the same name to a person. */
export const snake = (name: string) => name.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/[^\p{L}\d]+/gu, "_").replace(/^_+|_+$/g, "").toLowerCase();
const ODD: Record<string, string> = { people: "person", children: "child", statuses: "status", movies: "movie", cookies: "cookie", quizzes: "quiz", leaves: "leave", bases: "base", databases: "database", cases: "case", purchases: "purchase", releases: "release", responses: "response", expenses: "expense", courses: "course", houses: "house", licenses: "license", invoices: "invoice", analyses: "analysis" };
export function singular(name: string): string {
  const cut = name.lastIndexOf("_") + 1, before = name.slice(0, cut), word = name.slice(cut);
  const one = ODD[word] ?? (/[^aeiou]ies$/.test(word) && word.length > 4 ? `${word.slice(0, -3)}y` : /(ss|sh|ch|x|s)es$/.test(word) ? word.slice(0, -2) : /(us|is|ss|data|news|media|series)$/.test(word) ? word : word.replace(/s$/, ""));
  return before + one;
}

export const tableOf = (tables: Table[], name: string) => tables.find(table => table.name === fullName(name));
/** Django writes the app in front, as in "bookings_booking", and others write "tbl_". */
export const base = (table: string) => { const name = snake(table.slice(table.indexOf(".") + 1)).replace(/^(tbl|tb|app|core|public)_(?=.)|^api_(?!(keys?|tokens?|requests?|calls?|logs?|usage)$)(?=.)/, ""), [first, ...rest] = name.split("_"); return rest.length && singular(first) === singular(rest[0]) ? rest.join("_") : name; };
export const last = (name: string) => name.slice(name.lastIndexOf("_") + 1);
export const isTime = (column: Column) => /^(timestamp|date)/.test(column.type);
export const isNumber = (column: Column) => /^(smallint|integer|bigint|numeric|real|double precision|money)/.test(column.type);
export const isText = (column: Column) => /^(text|character varying|character|citext)$/.test(column.type) || !!column.values;
export const by = (table: Table, names: string[], fits: (column: Column) => boolean = () => true) => { for (const name of names) { const column = table.columns.find(item => snake(item.name) === name && fits(item)); if (column) return column; } };

/* When something happened */

export const CREATED = "created_at created created_on date_created creation_date created_date created_time create_time inserted_at date_joined joined_at registered_at occurred_at happened_at event_time timestamp ts logged_at recorded_at submitted_at placed_at sent_at received_at started_at start_time time date at audited_at action_time observed_at".split(" ");
export const HAPPENED = "occurred_at happened_at event_time event_at timestamp ts time at logged_at recorded_at completed_at".split(" ");
export const CHANGED = "updated_at updated updated_on date_updated modified_at modified modified_on date_modified last_modified last_modified_at changed_at last_updated last_updated_at update_time observed_at".split(" ");

const LOG = /(^|_)(activity|activities|audit|audits|events?|logs?|tracking|actions?|lifecycle|milestones?|steps?|progress|done)(_|$)/;
export const NAMED_BY = "event_name event action activity activity_type event_type step milestone name type kind".split(" ");
export const isLog = (table: string) => LOG.test(base(table)) && !/(^|_)(webhook|http|request|error|email|stripe|polar|paddle|dodo|dodopayments|creem|cron|job|system|admin)s?(_|$)/.test(base(table));

/* Whose it is */

export const PEOPLE = new Set("user profile member person subscriber player patient student".split(" "));
export const isPeople = (table: string) => PEOPLE.has(last(singular(base(table))));
/** How other tables may name the customer, when no foreign key says it. */
export const ORG_IDS = "organization_id organisation_id org_id tenant_id workspace_id company_id business_id team_id account_id".split(" ");
export const USER_IDS = "user_id member_id profile_id created_by_id created_by author_id actor_id owner_id performed_by performed_by_id created_by_user_id".split(" ");

/* What a payment provider calls it */

/** How a column begins that holds the ids of each of them. */
const BEGINS: Record<string, string[]> = { stripe: ["stripe"], polar: ["polar"], paddle: ["paddle"], dodo: ["dodo", "dodopayments", "dodo_payments"], creem: ["creem"], woocommerce: ["woocommerce", "woo", "wc"], shopify: ["shopify"] };
/** Or it only says that it is about payments. */
const SOMEBODY = "provider payment_provider billing_provider payment payments billing processor gateway".split(" ");
/** The two shops count theirs. Everybody else writes letters, or a uuid. */
export const isTheirId = (column: Column) => isText(column) || column.type === "uuid" || (/^(woocommerce|woo|wc|shopify)_/.test(snake(column.name)) && /^(smallint|integer|bigint)$/.test(column.type));

export interface Theirs { column?: string; /** Those of other providers that are connected too. A line reads only one. */ more: string[]; /** Nothing of a provider that is connected can hide behind another name. */ sure: boolean }
/** Where a table keeps what a payment provider calls a subscription or a customer, those that are connected first. `itself` is a table of nothing else, in which "paddle_id" says enough. */
export function theirId(table: Table, what: "subscription" | "customer", connected: readonly string[] = [], itself = false): Theirs {
  const ends = what === "customer" ? ["customer_id", "customer"] : ["subscription_id", "subscription", "sub_id"], find = (begins: string[], ends: string[]) => by(table, begins.flatMap(begin => ends.map(end => `${begin}_${end}`)), isTheirId)?.name;
  const of = (name: string) => find(BEGINS[name] ?? [], itself ? [...ends, "id"] : ends), [column, ...more] = connected.flatMap(name => of(name) ?? []);
  if (column) return { column, more, sure: !more.length };
  // "external_customer_id" is as often from a list of contacts.
  const any = find(what === "customer" ? SOMEBODY : [...SOMEBODY, "external"], ends), other = Object.keys(BEGINS).map(of).find(Boolean);
  return { column: connected.length ? any ?? other : other ?? any, more, sure: !!any };
}
