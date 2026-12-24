import { describe, expect, it } from "vitest";
import type { Column, Table } from "../lib/sync/catalog.ts";
import { keepable, testColumns } from "../lib/sync/columns.ts";
import { compare } from "../lib/sync/compare.ts";
import { parseMapping, type EventStream, type Mapping } from "../lib/sync/mapping.ts";
import { singular, snake } from "../lib/sync/names.ts";
import { theirIdColumns, theirKey } from "../lib/sync/offers.ts";
import { atTime, customerTables, followable, freeName, merge, suggest, type Site, type Suggestion } from "../lib/sync/suggest.ts";
import { conditionWords, describeAccount, describeEvent, eventLabel, isOpen, listLines, sayOnce } from "../lib/sync/words.ts";

const TYPES: Record<string, string> = { int: "integer", big: "bigint", num: "numeric", bool: "boolean", time: "timestamp with time zone", vc: "character varying" };
/**
 * A table in one line: "id uuid!, org_id uuid > orgs, status text(open|paid), paid_at time?". The mark ! is the primary key,
 * ? may be empty, * has an index and > points at another table.
 */
function table(name: string, columns: string, rows: number | null = 500): Table {
  const refs: Table["refs"] = [], key: string[] = [];
  const list = columns.split(/,(?![^(]*\))/).map((part): Column => {
    const [, column, type, values, marks, to] = part.trim().match(/^(\S+) (\w+)(?:\(([^)]*)\))?([!?*]*)(?: > (\S+))?$/)!;
    if (to) refs.push({ column, table: to.includes(".") ? to : `public.${to}`, to: "id" });
    if (marks.includes("!")) key.push(column);
    return { name: column, type: TYPES[type] ?? type, allowed: true, indexed: /[!*]/.test(marks), empty: marks.includes("?"), ...(values === undefined ? {} : { values: values ? values.split("|") : [] }) };
  });
  return { name: name.includes(".") ? name : `public.${name}`, view: false, rows, key: key.length ? key : null, unique: key.length === 1 ? key : [], columns: list, refs, guarded: false, policy: false };
}
const site: Site = { signup: "signup_completed", currency: "SEK", sent: [], stripe: false };
const nameOf = (stream: EventStream) => (typeof stream.event === "string" ? stream.event : `<${stream.event.column}>`);
const names = (plan: Suggestion, on = true) => plan.events.filter(item => item.on === on).map(item => nameOf(item.stream));
const line = (plan: Suggestion, event: string) => { const found = plan.events.find(item => nameOf(item.stream) === event); if (!found) throw new Error(`No ${event} among ${plan.events.map(item => nameOf(item.stream)).join(", ")}`); return found; };
/** Whatever is suggested has to be a mapping that the server takes. */
const checked = (plan: Suggestion) => parseMapping(JSON.parse(JSON.stringify({ accounts: plan.accounts.map(item => item.stream), subscriptions: plan.subscriptions.map(item => item.stream), leads: plan.leads.map(item => item.stream), events: plan.events.map(item => item.stream) })));

const saas = [
  table("organizations", "id uuid!, name text, plan text(free|pro), contact_email text, is_demo bool, utm_source text, utm_campaign text, activated_at time?, created_at time, updated_at time", 240),
  table("users", "id uuid!, email text, full_name text, locale text, last_seen_at time?, created_at time", 420),
  table("memberships", "organization_id uuid! > organizations, user_id uuid!* > users, role text(owner|member), created_at time", 420),
  table("projects", "id uuid!, organization_id uuid* > organizations, title text, status text(active|archived), created_at time, updated_at time", 480),
  table("tasks", "id uuid!, project_id uuid* > projects, created_by uuid? > users, title text, status text(open|done), completed_at time?, created_at time, updated_at time", 2400),
  table("comments", "id uuid!, task_id uuid* > tasks, author_id uuid > users, body text, created_at time", 960),
  table("subscriptions", "id uuid!, organization_id uuid > organizations, plan text(pro|team), status text(active|canceled), trial_ends_at time?, current_period_end time?, canceled_at time?, created_at time, updated_at time", 160),
  table("invoices", "id uuid!, organization_id uuid > organizations, status text(open|paid), amount_paid int, currency text, paid_at time?, created_at time", 480),
  table("audit_log", "id big!, organization_id uuid > organizations, action text(create|update|delete), created_at time", 90_000),
  table("api_keys", "id uuid!, organization_id uuid > organizations, created_at time", 30),
  table("schema_migrations", "version text!, inserted_at time", 80),
];

describe("which rows are new or have changed", () => {
  const cursors = (columns: string, rows = 500) => suggest([table("organizations", "id uuid!, plan text(free|pro), created_at time, updated_at time", 40), table("projects", `id uuid!, organization_id uuid* > organizations, ${columns}`, rows)], site).events.filter(item => item.stream.table === "public.projects").map(item => item.stream.cursor);
  it("lets the day a row was added stand in for a last change that can be empty", () => {
    expect(cursors("created_at time, updated_at time")).toEqual(["updated_at"]);
    expect(cursors("created_at time, updated_at time?")).toEqual([["updated_at", "created_at"]]);
    expect(cursors("created_at time?, updated_at time?, completed_at time?")).toEqual([["updated_at", "created_at"], ["updated_at", "created_at"]]);
    expect(cursors("created_at time")).toEqual(["created_at"]);
    // Without an index on it, looking for changes would read all of a large table each time.
    expect(cursors("created_at time*, updated_at time?", 200_000)).toEqual(["created_at"]);
    expect(cursors("created_at time*, updated_at time?*", 200_000)).toEqual([["updated_at", "created_at"]]);
  });
  it("reads a table of customers or subscriptions whole when nothing says that a row is new", () => {
    const plan = (dates: string) => { const { accounts, subscriptions } = suggest([table("organizations", `id uuid!, plan text(free|pro), ${dates}`, 40), table("subscriptions", `id uuid!, organization_id uuid* > organizations, status text(active|canceled), price int, started_on date, ${dates}`, 40)], site); return [accounts[0].stream.cursor, subscriptions[0].stream.cursor]; };
    expect(plan("updated_at time?, created_at time")).toEqual([["updated_at", "created_at"], ["updated_at", "created_at"]]);
    expect(plan("updated_at time?")).toEqual([undefined, undefined]);
  });
  it("mends a line from before that never saw the rows without a last change", () => {
    const tables = [table("organizations", "id uuid!, plan text(free|pro), created_at time, updated_at time?", 40)], old = { accounts: [{ name: "organizations", table: "organizations", id: "id", account: "id", cursor: "updated_at" }], events: [{ name: "signups", table: "public.organizations", id: "id", cursor: "created_at", time: "created_at", event: "signup_completed", account: "id" }] };
    const found = merge(parseMapping(old), suggest(tables, site), tables);
    expect([found.accounts[0].stream.cursor, found.events[0].stream.cursor]).toEqual([["updated_at", "created_at"], "created_at"]);
    // Without any other date the whole table is read each time, and an event has a date of its own.
    const bare = [table("organizations", "id uuid!, plan text(free|pro), updated_at time?", 40), table("visits", "id uuid!, organization_id uuid* > organizations, visited_at time, updated_at time?", 40)];
    const before = { accounts: [{ name: "organizations", table: "organizations", id: "id", account: "id", cursor: "updated_at" }], events: [{ name: "visits", table: "visits", id: "id", cursor: "updated_at", time: "visited_at", event: "visited", account: "organization_id" }, { name: "edits", table: "visits", id: "id", cursor: "updated_at", time: "updated_at", event: "edited", account: "organization_id" }] };
    const after = merge(parseMapping(before), suggest(bare, site), bare);
    expect([after.accounts[0].stream.cursor, ...after.events.slice(0, 2).map(item => item.stream.cursor)]).toEqual([undefined, ["updated_at", "visited_at"], "updated_at"]);
  });
});

describe("a product with teams", () => {
  const plan = suggest(saas, site);
  it("finds the customers, what to keep about them and who to leave out", () => {
    expect(plan.table).toBe("public.organizations");
    expect(plan.accounts[0].stream).toMatchObject({ table: "public.organizations", id: "id", account: "id", created_at: "created_at", cursor: "updated_at", props: { plan: "plan" }, exclude_when: [{ column: "is_demo", op: "eq", value: true }], attribution: { utm_source: "utm_source", utm_campaign: "utm_campaign" } });
    // Two tables with a plan. Under one name it would say whatever was read last.
    expect(plan.accounts[1].stream).toMatchObject({ table: "public.subscriptions", account: "organization_id", props: { status: "status", subscription_plan: "plan" } });
    checked(plan);
  });
  it("never proposes a name, an address or free text", () => {
    const columns = JSON.stringify(plan);
    for (const word of ["email", "full_name", "title", "body", "\"name\":\"name\""]) expect(columns).not.toContain(word);
  });
  it("follows what customers do, also through other tables", () => {
    expect(names(plan)).toEqual(expect.arrayContaining(["signup_completed", "activated", "membership_added", "user_added", "invoice_paid", "trial_started", "project_created", "task_created", "comment_added", "task_completed", "subscription_started", "subscription_canceled"]));
    expect(line(plan, "task_created").stream).toMatchObject({ account: "project_id", through: [{ table: "public.projects", id: "id", account: "organization_id" }], user: "created_by" });
    expect(line(plan, "comment_added").stream).toMatchObject({ account: "task_id", through: [{ table: "public.tasks", id: "id", account: "project_id" }, { table: "public.projects", id: "id", account: "organization_id" }], user: "author_id" });
    expect(line(plan, "task_completed").stream).toMatchObject({ time: "completed_at", cursor: "updated_at", where: [{ column: "completed_at", op: "not_null" }] });
  });
  it("finds the team of a person in the memberships", () => {
    expect(line(plan, "user_added").stream).toMatchObject({ table: "public.users", account: "id", user: "id", through: [{ table: "public.memberships", id: "user_id", account: "organization_id" }] });
  });
  it("counts paid invoices as money, in cents when Stripe wrote them", () => {
    expect(line(plan, "invoice_paid").stream).toMatchObject({ time: "paid_at", where: [{ column: "status", op: "in", value: ["paid"] }], revenue: { amount: "amount_paid", currency: { column: "currency" }, divide_by: 100 } });
  });
  it("leaves out the machinery and logs that only say that a row changed", () => {
    for (const name of ["audit_log", "api_keys", "schema_migrations"]) expect(plan.events.some(item => item.stream.table.endsWith(name))).toBe(false);
  });
  it("does not count twice what already arrives in another way", () => {
    const twice = suggest(saas, { ...site, stripe: true, sent: ["signup_completed"] });
    expect(line(twice, "invoice_paid")).toMatchObject({ on: false, note: "stripe" });
    expect(line(twice, "signup_completed")).toMatchObject({ on: false, note: "sent" });
    const logged = suggest([...saas, table("product_events", "id uuid!, organization_id uuid > organizations, event_name text(activated|report_exported), occurred_at time", 900)], site);
    expect(line(logged, "<event_name>")).toMatchObject({ on: true });
    expect(line(logged, "activated")).toMatchObject({ on: false, note: "logged" });
  });
});

describe("other ways to name things", () => {
  it("reads Prisma's names, and does not take the sign-in table called Account for the customers", () => {
    const plan = suggest([
      table("Account", "id text!, userId text > User, provider text, providerAccountId text, access_token text", 900),
      table("User", "id text!, email text, createdAt time, updatedAt time", 900),
      table("Team", "id text!, name text, plan text, onboardingCompletedAt time?, createdAt time, updatedAt time", 300),
      table("TeamMember", "id text!, teamId text* > Team, userId text* > User, role role(OWNER|MEMBER), createdAt time", 900),
      table("Project", "id text!, teamId text > Team, createdById text > User, createdAt time, updatedAt time", 1200),
    ], site);
    expect(plan.table).toBe("public.Team");
    expect(names(plan)).toEqual(expect.arrayContaining(["onboarding_completed", "member_added", "project_created", "user_added"]));
    expect(line(plan, "project_created").stream).toMatchObject({ account: "teamId", user: "createdById" });
    expect(line(plan, "user_added").stream.through).toEqual([{ table: "public.TeamMember", id: "userId", account: "teamId" }]);
    checked(plan);
  });
  it("reads Django's names and its many to many tables", () => {
    const plan = suggest([
      table("accounts_organization", "id big!, name vc, tier vc(free|gold), created time, modified time", 80),
      table("auth_user", "id int!, email vc, password vc, is_staff bool, date_joined time", 300),
      table("accounts_organization_users", "id big!, organization_id big > accounts_organization, user_id int* > auth_user", 300),
      table("bookings_booking", "id big!, organization_id big > accounts_organization, status vc(new|cancelled), created time, cancelled_at time?", 700),
      table("django_session", "session_key vc!, expire_date time", 4000),
    ], site);
    expect(plan.table).toBe("public.accounts_organization");
    expect(names(plan)).toEqual(["signup_completed", "user_added", "booking_made", "booking_cancelled"]);
    expect(line(plan, "user_added").stream.through).toEqual([{ table: "public.accounts_organization_users", id: "user_id", account: "organization_id" }]);
  });
  it("takes people for the customers when there is nothing above them", () => {
    const plan = suggest([
      table("profiles", "id uuid!, username text, country text, is_test bool, created_at time, updated_at time", 300),
      table("workouts", "id uuid!, user_id uuid > profiles, kind text(run|bike), duration_minutes int, completed_at time?, created_at time", 5000),
    ], site);
    expect(plan.table).toBe("public.profiles");
    expect(line(plan, "workout_created").stream).toMatchObject({ account: "user_id", props: { kind: "kind", duration_minutes: "duration_minutes" } });
    expect(line(plan, "workout_created").stream.user).toBeUndefined();
  });
  it("does not call an order paid when nobody can tell", () => {
    const shop = (state: string) => suggest([table("companies", "id big!, plan vc, created_at time", 9), table("orders", `id big!, company_id big > companies, total num, ${state}, created_at time`, 50)], site);
    expect(line(shop("state vc(pending|paid)"), "order_paid")).toMatchObject({ on: true, stream: { where: [{ column: "state", op: "in", value: ["paid"] }] } });
    expect(line(shop("state vc()"), "order_paid")).toMatchObject({ on: false, note: "unsure" });
    expect(line(shop("paid_at time?"), "order_paid")).toMatchObject({ on: true, stream: { time: "paid_at", where: [{ column: "paid_at", op: "not_null" }] } });
  });
  it("tells a log from concerts that are called events", () => {
    const of = (columns: string) => names(suggest([table("venues", "id uuid!, created_at time", 20), table("events", `id uuid!, venue_id uuid > venues, ${columns}, created_at time`, 400)], site));
    expect(of("event_type text(opened|closed)")).toContain("<event_type>");
    expect(of("name text, data jsonb")).toContain("<name>");
    expect(of("name text, starts_at time")).toContain("event_created");
  });
  it("switches on what an empty product will fill, and nothing from a table that stays empty in a busy one", () => {
    const tables = (rows: number) => [table("teams", "id uuid!, created_at time", rows), table("posts", "id uuid!, team_id uuid > teams, created_at time", 0)];
    expect(line(suggest(tables(0), site), "post_created").on).toBe(true);
    expect(line(suggest(tables(900), site), "post_created")).toMatchObject({ on: false, note: "empty" });
  });
  it("keeps the list short, and says when a first read would be long", () => {
    const many = suggest([table("teams", "id uuid!, created_at time"), ...Array.from({ length: 30 }, (_, i) => table(`thing${i}`, "id uuid!, team_id uuid > teams, created_at time")), table("messages", "id uuid!, team_id uuid > teams, created_at time", 8_000_000)], site);
    expect(names(many).length).toBe(14);
    expect(line(many, "message_sent")).toMatchObject({ on: false, note: "large" });
  });
  it("has nothing to say about an empty database", () => { expect(suggest([], site)).toEqual({ table: null, accounts: [], subscriptions: [], leads: [], events: [] }); });
});

describe("the pieces", () => {
  it("knows the same name in different clothes", () => {
    expect(["organizationId", "OrganizationID", "organization_id", "organization-id"].map(snake)).toEqual(Array(4).fill("organization_id"));
    expect(["companies", "invoices", "statuses", "people", "boxes", "business", "order_items"].map(singular)).toEqual(["company", "invoice", "status", "person", "box", "business", "order_item"]);
  });
  it("offers columns that sort customers, never who they are", () => {
    const offered = keepable(table("customers", "id uuid!, first_name text, email text, phone text, personnummer text, notes text, api_token text, team_id uuid > teams, plan text, seats int, is_active bool, company_size text, stripe_customer_id text, website text"));
    expect(offered.map(item => item.column)).toEqual(["plan", "seats", "is_active", "company_size"]);
    expect(offered.filter(item => item.likely).map(item => item.column)).toEqual(["plan", "seats", "company_size"]);
  });
  it("puts the columns that sort rows first in a condition", () => {
    expect(testColumns(saas[4]).map(column => column.name)).toEqual(["status", "title", "completed_at", "created_at", "updated_at", "id", "project_id", "created_by"]);
  });
  it("moves a line to another date, with the condition that belongs to it", () => {
    const task = saas[4], started = suggest(saas, site).events.find(item => nameOf(item.stream) === "task_created")!.stream;
    const done = atTime({ ...started, where: [{ column: "status", op: "eq", value: "done" }] }, task, "completed_at");
    expect(done).toMatchObject({ time: "completed_at", where: [{ column: "completed_at", op: "not_null" }, { column: "status", op: "eq", value: "done" }] });
    expect(atTime(done, task, "created_at")).toMatchObject({ time: "created_at", where: [{ column: "status", op: "eq", value: "done" }] });
  });
  it("can follow any table that leads to a customer, and says what the others miss", () => {
    const all = new Map(followable([...saas, table("exchange_rates", "id int!, day time, rate num"), table("reactions", "comment_id uuid > comments, created_at time"), table("seats", "id int!, organization_id uuid > organizations")], "public.organizations", site).map(item => [item.table.name, item]));
    expect(all.get("public.api_keys")).toMatchObject({ event: { stream: { account: "organization_id", event: "api_key_created" } }, subscription: { stream: { account: "organization_id", started: "created_at" } }, lead: { stream: { kind: "Api key", account: "organization_id" } } });
    expect(all.get("public.exchange_rates")).toMatchObject({ event: { missing: "customer" }, subscription: { missing: "customer" }, lead: { stream: { time: "day" } } });
    expect(all.get("public.reactions")).toMatchObject({ event: { missing: "key" }, subscription: { missing: "key" }, lead: { missing: "key" } });
    expect(all.get("public.seats")).toMatchObject({ event: { missing: "date" }, subscription: { missing: "date" }, lead: { missing: "date" } });
    expect(freeName("tasks", ["tasks", "tasks_2"])).toBe("tasks_3");
  });
  it("prefers the organizations over what only sounds like them", () => {
    expect(customerTables([table("company_settings", "id uuid!, company_id uuid > companies"), table("companies", "id uuid!"), table("account", "id uuid!, provider_id text, user_id uuid")]).map(item => item.name)).toEqual(["public.companies", "public.company_settings"]);
  });
  it("starts a change from what is read now, with the other suggestions off", () => {
    const mine: Mapping = { accounts: [{ name: "orgs", table: "organizations", id: "id", account: "id" }], events: [{ name: "tasks", table: "tasks", id: "id", event: "job_added", time: "created_at", account: "project_id" }] }, plan = merge(mine, suggest(saas, site), saas);
    expect(plan.accounts[0]).toMatchObject({ on: true, stream: mine.accounts![0] });
    expect(plan.events[0]).toMatchObject({ on: true, rows: 2400, stream: mine.events![0] });
    expect(plan.events.slice(1).some(item => item.on)).toBe(false);
    // The same table and date again would be the same event twice, and a new line never takes the name of one that is read.
    expect(plan.events.filter(item => item.stream.table.endsWith("tasks") && item.stream.time === "created_at")).toHaveLength(1);
    expect(new Set([...plan.accounts, ...plan.events].map(item => item.stream.name)).size).toBe(plan.accounts.length + plan.events.length);
  });
});

describe("how it is said", () => {
  const event = (extra: Partial<EventStream>): EventStream => ({ name: "x", table: "public.tasks", id: "id", event: "task_completed", time: "completed_at", account: "org_id", ...extra });
  it("describes a line the way a person would", () => {
    expect(describeEvent(event({ where: [{ column: "completed_at", op: "not_null" }], through: [{ table: "public.projects", id: "id", account: "org_id" }] }))).toBe("When completed_at is filled in, in tasks, found through projects");
    expect(describeEvent(event({ table: "invoices", time: "paid_at", where: [{ column: "status", op: "in", value: ["paid", "settled"] }], revenue: { amount: "total", currency: "SEK" } }))).toBe("Every new row in invoices, where status is paid or settled, with total as the money");
    expect(eventLabel(event({ event: { column: "step" } }), ["profile_added", "first_project"])).toBe("Profile added and first project");
    expect(eventLabel(event({ event: { column: "step" }, table: "public.onboarding_steps" }))).toBe("Onboarding steps");
    expect(describeAccount({ name: "x", table: "subscriptions", id: "id", account: "org_id", props: { subscription_plan: "plan", status: "status" } })).toBe("Status and subscription_plan");
    expect(describeAccount({ name: "x", table: "payers", id: "id", account: "org_id", stripe_customer: "paddle_customer_id" })).toBe("Who pays (paddle_customer_id)");
    expect([{ column: "a", op: "gt" as const, value: "2026-01-31" }, { column: "a", op: "gt" as const, value: 5 }, { column: "a", op: "is_null" as const }].map(conditionWords)).toEqual(["a is after 2026-01-31", "a is more than 5", "a is empty"]);
  });
  it("knows when a condition is only half written", () => {
    expect([{ column: "a", op: "in" as const, value: [] }, { column: "a", op: "gt" as const, value: "" }, { column: "a", op: "eq" as const, value: false }, { column: "a", op: "not_null" as const }].map(isOpen)).toEqual([true, true, false, false]);
    expect(() => parseMapping({ events: [event({ where: [{ column: "a", op: "in", value: [] }] })] })).toThrow("needs at least one value");
  });
  it("says a note about several lines once", () => {
    const mapping: Mapping = { events: [event({ name: "one" }), event({ name: "two", event: "invoice_paid" })] };
    expect(sayOnce(["one: some rows are late.", "two: some rows are late.", "The connection is not encrypted. Turn on SSL: it helps."], mapping)).toEqual(["Task completed and invoice paid: some rows are late.", "The connection is not encrypted. Turn on SSL: it helps."]);
  });
});

describe("what a change means for rows that were read before", () => {
  const before = parseMapping({ accounts: [{ name: "orgs", table: "orgs", id: "id", account: "id", props: { plan: "plan", size: "size" } }, { name: "subs", table: "subs", id: "id", account: "org_id", props: { status: "status" } }], events: [{ name: "tasks", table: "tasks", id: "id", event: "task_created", time: "created_at", account: "org_id" }, { name: "notes", table: "notes", id: "id", event: "note_created", time: "created_at", account: "org_id" }] });
  const change = (edit: (next: any) => void) => { const next = structuredClone(before) as any; edit(next); return compare(before, next); };
  it("sees no difference in another order of the same settings", () => {
    const shuffled = JSON.parse(JSON.stringify(before), (_, value) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value));
    expect(compare(before, shuffled)).toEqual({ gone: [], again: [], other: [], props: [], stale: [] });
  });
  it("reads a line again when it is told otherwise, and starts over when it reads other rows", () => {
    expect(change(next => { next.events[0].event = "job_created"; })).toMatchObject({ again: ["tasks"], other: [], gone: [] });
    expect(change(next => { next.events[0].where = [{ column: "kind", op: "eq", value: "a" }]; })).toMatchObject({ again: [], other: ["tasks"] });
    expect(change(next => { next.events.splice(1, 1); })).toMatchObject({ gone: ["notes"], again: [], other: [] });
  });
  it("tells properties that were taken out of a line from those of a line that is gone", () => {
    expect(change(next => { delete next.accounts[0].props.size; })).toMatchObject({ again: ["orgs"], props: ["size"], stale: [] });
    expect(change(next => { next.accounts.splice(1, 1); })).toMatchObject({ gone: ["subs"], props: [], stale: ["status"] });
    expect(change(next => { next.accounts.splice(1, 1); next.accounts[0].props.status = "state"; })).toMatchObject({ props: [], stale: [] });
  });
});

describe("a line about money or leads that is changed", () => {
  const before = parseMapping({
    subscriptions: [{ name: "subs", table: "subs", id: "id", account: "org_id", started: "created_at", plan: "plan", amount: "price", status: { column: "state", means: { betald: "active" } } }],
    leads: [{ name: "requests", table: "requests", id: "id", kind: "Demo", time: "created_at" }],
  });
  const change = (edit: (subs: any, requests: any) => void) => { const next = structuredClone(before) as any; edit(next.subscriptions[0], next.leads[0]); return compare(before, next); };
  it("works out a price anew when it was read in the wrong way, and not when something is only said about it", () => {
    for (const edit of [(s: any) => { s.amount = "fee"; }, (s: any) => { s.divide_by = 100; }, (s: any) => { s.interval = "year"; }, (s: any) => { s.started = "paid_at"; }, (s: any) => { s.status.means.betald = "late"; }, (s: any) => { delete s.amount; s.prices = { pro: 5 }; }, (s: any) => { s.amount = 49; }]) expect(change(edit)).toMatchObject({ other: ["subs"], again: [] });
    // A word that nobody could place before, a date that was missing, and what is kept next to it.
    for (const edit of [(s: any) => { s.status.means.vilande = "paused"; }, (s: any) => { s.ended = "ended_at"; }, (s: any) => { s.props = { method: "method" }; }, (s: any) => { s.plan = "plan_key"; }]) expect(change(edit)).toMatchObject({ other: [], again: ["subs"] });
  });
  it("lets a price that somebody wrote down change from today on", () => {
    const flat = (amount: number) => parseMapping({ subscriptions: [{ name: "subs", table: "subs", id: "id", account: "org_id", started: "created_at", amount }] });
    expect(compare(flat(49), flat(59))).toMatchObject({ again: ["subs"], other: [] });
    expect(compare(flat(49), flat(49))).toMatchObject({ again: [], other: [] });
  });
  it("reads leads again, and starts over when they are other rows", () => {
    expect(change((_, r) => { r.status = "state"; })).toMatchObject({ again: ["requests"], other: [] });
    expect(change((_, r) => { r.table = "inquiries"; })).toMatchObject({ again: [], other: ["requests"] });
  });
  it("keeps what is read on, and proposes nothing about the same table again", () => {
    const tables = [table("orgs", "id uuid!, created_at time"), table("subs", "id uuid!, org_id uuid > orgs, plan text, price num, state text, created_at time"), table("requests", "id uuid!, created_at time"), table("subscriptions", "id uuid!, org_id uuid > orgs, plan text, price num, created_at time"), table("demo_requests", "id uuid!, created_at time")];
    const merged = merge(before, suggest(tables, site), tables);
    expect(merged.subscriptions.map(item => [item.stream.name, item.stream.table, item.on])).toEqual([["subs", "subs", true], ["recurring", "public.subscriptions", false]]);
    expect(merged.leads.map(item => [item.stream.name, item.on])).toEqual([["requests", true], ["demo_requests", false]]);
  });
  it("says every line in words", () => {
    const said = listLines(parseMapping({
      accounts: [{ name: "orgs", table: "orgs", id: "id", account: "id" }],
      subscriptions: [{ name: "a", table: "billing.subs", id: "id", account: "org_id", started: "created_at", plan: "plans.name", amount: "plans.price", interval: { column: "every" }, quantity: "seats", plans: { column: "plan_id", table: "plans", id: "id" }, where: [{ column: "method", op: "eq", value: "invoice" }] }, { name: "b", table: "subs", id: "id", account: "org_id", started: "created_at", amount: 49, interval: "3 months" }, { name: "c", table: "subs", id: "id", account: "org_id", started: "created_at", plan: "plan", prices: { pro: 5 } }],
      leads: [{ name: "d", table: "requests", id: "id", kind: { column: "type" }, time: "created_at", visit: "fs_visit" }],
    }), "teams");
    expect(said.map(line => [line.label, line.from])).toEqual([
      ["Teams", "From orgs"],
      ["Billing subs", "Every row in billing.subs, where method is invoice, with price from plans as the price per every, times seats"],
      ["Subs", "Every row in subs, with 49 as the price every 3 months"],
      ["Subs", "Every row in subs, with a price for each plan"],
      ["Requests", "Every new row in requests, named by type, with the visit from fs_visit"],
    ]);
  });
});

describe("a database without the customers themselves", () => {
  const billing = [table("subscriptions", "id uuid!, org_id uuid, plan text, monthly_price num, status text(active), created_at time, updated_at time", 40), table("usage_events", "id big!, org_id uuid, event_name text(report_exported), created_at time", 900), table("invoices", "id uuid!, subscription_id uuid* > subscriptions, amount num, paid_at time?, created_at time", 80), table("price_changes", "id int!, created_at time", 5)];
  it("goes by the name of a column, and keeps nothing about a customer", () => {
    const plan = suggest(billing, site);
    expect(plan).toMatchObject({ table: null, accounts: [], subscriptions: [{ on: true, stream: { account: "org_id", amount: "monthly_price" } }] });
    expect(names(plan)).toEqual(["<event_name>", "invoice_paid"]);
    expect(line(plan, "invoice_paid").stream).toMatchObject({ account: "subscription_id", through: [{ table: "public.subscriptions", id: "id", account: "org_id" }] });
    checked(plan);
  });
  it("offers every table that leads somewhere to be picked by hand", () => {
    const offered = followable(billing, null, site);
    expect(offered.map(item => ["stream" in item.event, "stream" in item.subscription])).toEqual([[true, true], [true, true], [true, true], [false, false]]);
    expect(offered[3]).toMatchObject({ event: { missing: "customer" }, subscription: { missing: "customer" }, lead: { stream: { kind: "Price change" } } });
  });
  it("does not take any table for the customers just because it is there", () => {
    expect(suggest([table("foretag", "id int!, created_at time")], site).table).toBeNull();
    expect(suggest([table("foretag", "id int!, created_at time"), table("bokningar", "id int!, foretag_id int > foretag, created_at time")], site).table).toBe("public.foretag");
  });
});

describe("tables with subscriptions", () => {
  const orgs = table("organizations", "id uuid!, name text, stripe_id text?, created_at time", 240), only = (columns: string, more: Table[] = [], given: Partial<Site> = {}) => suggest([orgs, ...more, table("subscriptions", `id uuid!, organization_id uuid > organizations, ${columns}`, 160)], { ...site, ...given });
  it("knows what each column is for", () => {
    const plan = only("plan_key text(pro|team), method text(card|invoice), billing_interval text(month|year), amount_sek int, seats int, status text(trialing|active|canceled), trial_ends_at time?, activated_at time?, canceled_at time?, current_period_end time?, stripe_subscription_id text?, created_at time, updated_at time");
    expect(plan.subscriptions).toEqual([{ on: true, rows: 160, stream: {
      name: "recurring", table: "public.subscriptions", id: "id", cursor: "updated_at", account: "organization_id", plan: "plan_key", amount: "amount_sek", interval: { column: "billing_interval" }, status: { column: "status" }, started: "created_at", trial_ends: "trial_ends_at", paid_from: "activated_at", canceled: "canceled_at",
      stripe_subscription: "stripe_subscription_id", props: { method: "method", seats: "seats" },
    } }]);
    expect(plan.accounts[0].stream.stripe_customer).toBe("stripe_id");
    // They tell this themselves, so the same events from their dates stay off.
    for (const event of ["trial_started", "subscription_started", "subscription_activated", "subscription_canceled"]) expect(line(plan, event)).toMatchObject({ on: false, note: "told" });
    checked(plan);
  });
  it("ties customers to whoever pays, at each provider that is connected", () => {
    const paying = (columns: string, keys?: string[]) => { const plan = suggest([table("organizations", `id uuid!, name text, ${columns}, created_at time, updated_at time`, 240)], { ...site, keys }); checked(plan); return plan.accounts.map(({ stream, on }) => [stream.name, stream.table, stream.cursor, stream.stripe_customer, on]); };
    expect(paying("polar_id uuid?")).toEqual([["organizations", "public.organizations", "updated_at", "polar_id", true]]); expect(paying("external_customer_id text?")).toEqual([["organizations", "public.organizations", "updated_at", undefined, true]]);
    const both = "stripe_id text?, paddle_customer_id text?"; expect(paying(both, ["paddle"])).toEqual([["organizations", "public.organizations", "updated_at", "paddle_customer_id", true]]);
    expect(paying(both, ["stripe", "paddle"])).toEqual([["organizations", "public.organizations", "updated_at", "stripe_id", true], ["organizations_2", "public.organizations", "updated_at", "paddle_customer_id", true]]);
  });
  it("reads Laravel's names, where the price stands in Stripe", () => {
    const plan = only("name text, stripe_id text, stripe_status text, stripe_price text?, quantity int?, trial_ends_at time?, ends_at time?, created_at time, updated_at time");
    expect(plan.subscriptions).toEqual([]);
    expect(names(plan)).toContain("subscription_started");
  });
  it("finds the price in the table of plans", () => {
    const plans = table("plans", "id int!, key text, name text, price_cents int, currency text, interval text(month|year)", 4), plan = only("plan_id int > plans, quantity int, is_active bool, start_date date, end_date date?", [plans]);
    expect(plan.subscriptions[0]).toMatchObject({ on: true, stream: { plans: { column: "plan_id", table: "public.plans", id: "id" }, plan: "plans.name", amount: "plans.price_cents", divide_by: 100, currency: { column: "plans.currency" }, interval: { column: "plans.interval" }, quantity: "quantity", status: { column: "is_active" }, started: "start_date", ends: "end_date" } });
    checked(plan);
    // Without a foreign key, the name of the column leads there.
    const loose = { ...plans, unique: ["id", "key"] };
    expect(only("plan_key text, created_at time", [loose]).subscriptions[0].stream).toMatchObject({ plan: "plan_key", plans: { column: "plan_key", table: "public.plans", id: "key" }, amount: "plans.price_cents" });
  });
  it("takes the period from the name of the price, and cents only where they are", () => {
    const of = (columns: string) => only(`plan text, ${columns}, created_at time`).subscriptions[0].stream;
    expect(of("monthly_price num, yearly_price num")).toMatchObject({ amount: "monthly_price" });
    expect(of("monthly_price num").interval).toBeUndefined();
    expect(of("annual_price_eur num")).toMatchObject({ amount: "annual_price_eur", currency: "EUR", interval: "year" });
    expect(of("price_per_seat int, seats int, stripe_subscription_id text")).toMatchObject({ amount: "price_per_seat", quantity: "seats", divide_by: 100 });
    expect(of("price int, seats int").quantity).toBeUndefined();
    // Whole kronor, although Stripe is right next to it.
    expect(of("amount_nok int, stripe_customer_id text")).toMatchObject({ currency: "NOK", stripe_customer: "stripe_customer_id" });
    expect(of("amount_nok int, stripe_customer_id text").divide_by).toBeUndefined();
    // A name that ends like a currency is not always one.
    expect(of("price num, amount_all num").currency).toBeUndefined();
  });
  it("leaves off what somebody has to say something about first", () => {
    const priceless = only("plan text(pro|team), status text(active), created_at time");
    expect(priceless.subscriptions[0]).toMatchObject({ on: false, note: "prices", stream: { plan: "plan", prices: {} } });
    // Until then, its dates are followed as before.
    expect(line(priceless, "subscription_started").on).toBe(true);
    expect(suggest([orgs, table("contracts", "id uuid!, organization_id uuid > organizations, price num, created_at time")], site).subscriptions[0]).toMatchObject({ on: false, note: "unsure" });
    expect(only("plan text, price num, created_at time", [], { stripe: true, keys: ["stripe"] }).subscriptions[0]).toMatchObject({ on: false, note: "stripe" });
    expect(only("plan text, price num, stripe_subscription_id text, created_at time", [], { stripe: true, keys: ["stripe"] }).subscriptions[0].on).toBe(true);
  });
  it("finds what any payment provider calls them, whoever is connected", () => {
    const of = (columns: string, keys: string[] = []) => { const { stream, on, note } = only(`plan text, price num, ${columns}, created_at time`, [], { stripe: keys.length > 0, keys }).subscriptions[0]; return [stream.stripe_subscription, stream.stripe_customer, on ? "on" : note]; };
    expect(of("polar_subscription_id uuid, polar_customer_id uuid", ["polar"])).toEqual(["polar_subscription_id", "polar_customer_id", "on"]);
    expect(of("paddle_id text, paddleCustomerId text", ["paddle"])).toEqual(["paddle_id", "paddleCustomerId", "on"]);
    expect(of("dodo_payments_subscription_id text, dodo_customer_id text", ["dodo"])).toEqual(["dodo_payments_subscription_id", "dodo_customer_id", "on"]);
    expect(of("creem_sub_id text, creem_customer text", ["creem"])).toEqual(["creem_sub_id", "creem_customer", "on"]);
    // A shop counts its own, and everybody else writes letters.
    expect(of("wc_subscription_id big, wc_customer_id int", ["woocommerce"])).toEqual(["wc_subscription_id", "wc_customer_id", "on"]); expect(of("paddle_subscription_id int, paddle_customer_id int", ["paddle"])).toEqual([undefined, undefined, "stripe"]);
    // A column called "provider" does not make it a table of a sign-in library.
    expect(of("provider text(paddle|polar), provider_subscription_id text, provider_customer_id text", ["paddle"])).toEqual(["provider_subscription_id", "provider_customer_id", "on"]); expect(of("external_subscription_id text, external_customer_id text", ["creem"])).toEqual(["external_subscription_id", undefined, "on"]);
    // Whoever moved has a column for each. The one that is connected says more, and next to two of them one of the columns would count twice.
    const moved = "stripe_subscription_id text?, stripe_customer_id text?, paddle_subscription_id text?, paddle_customer_id text?";
    expect(of(moved)).toEqual(["stripe_subscription_id", "stripe_customer_id", "on"]); expect(of(moved, ["paddle"])).toEqual(["paddle_subscription_id", "paddle_customer_id", "on"]); expect(of(moved, ["stripe", "paddle"])).toEqual(["stripe_subscription_id", "stripe_customer_id", "stripe"]);
    // It says nothing about those at the provider that is connected, so a person has to.
    expect(of("stripe_subscription_id text", ["polar"])).toEqual(["stripe_subscription_id", undefined, "stripe"]);
  });
  it("offers the columns that could be it, and the id of a row when others may have made it", () => {
    const offered = (columns: string) => { const made = table("subscriptions", columns); return [theirIdColumns(made), theirKey(made)].map(list => list.map(column => column.name)); };
    expect(offered("id text!, userId text, customerId text, customer_name text, customer_email text, productId text, checkoutId text, external_ref text, status text, seats int, billing_interval text(month|year), billingPeriod text, payment_method text, provider text(paddle|polar)")).toEqual([["customerId", "external_ref"], ["id"]]);
    expect(offered("id int!, wc_order_id big, payment_provider_id uuid, billing_day int")).toEqual([["wc_order_id", "payment_provider_id"], []]); expect(offered("stripe_subscription_id text!, plan text")).toEqual([["stripe_subscription_id"], []]);
  });
  it("counts whole numbers next to an id of Polar or Paddle in cents, and next to one of WooCommerce it does not", () => {
    const of = (columns: string) => only(`plan text, price int, ${columns}, created_at time`).subscriptions[0].stream.divide_by;
    expect([of("polar_subscription_id uuid"), of("paddle_id text"), of("woo_subscription_id int"), of("reference text")]).toEqual([100, 100, undefined, undefined]);
  });
  it("does not take a log of the same moments along with it", () => {
    const log = table("lifecycle_events", "id uuid!, organization_id uuid > organizations, event text(activated|subscription_started|trial_started), occurred_at time", 900);
    expect(line(only("price num, created_at time", [log]), "<event>").stream.where).toEqual([{ column: "event", op: "not_in", value: ["subscription_started", "trial_started"] }]);
    expect(line(only("status text, created_at time", [log]), "<event>").stream.where).toBeUndefined();
  });
});

describe("tables with leads", () => {
  const orgs = table("organizations", "id uuid!, name text, created_at time", 240);
  it("reads who asked for something, and what became of them", () => {
    const plan = suggest([orgs, table("demo_requests", "id uuid!, name text, email text, phone text, message text, company_size text, status text(new|won), frondsight_visit text?, page_url text, utm_source text?, utm_campaign text?, converted_organization_id uuid? > organizations, created_at time, updated_at time", 40)], site);
    expect(plan.leads).toEqual([{ on: true, rows: 40, stream: {
      name: "demo_requests", table: "public.demo_requests", id: "id", cursor: "updated_at", kind: "Demo request", time: "created_at", account: "converted_organization_id", status: "status", visit: "frondsight_visit", path: "page_url", attribution: { utm_source: "utm_source", utm_campaign: "utm_campaign" }, props: { company_size: "company_size" },
    } }]);
    // It is a lead, so it is no event of a customer and nothing that is known about one.
    expect([...plan.events, ...plan.accounts].some(item => item.stream.table === "public.demo_requests")).toBe(false);
    checked(plan);
  });
  it("lets every row say its own kind", () => {
    const plan = suggest([table("inquiries", "id int!, type text(quote|callback), created_at time", 40)], site);
    expect(plan).toMatchObject({ table: null, leads: [{ stream: { kind: { column: "type" } } }] });
    expect(["leads", "waitlist_entries", "sales_leads", "contact_form_submissions"].map(name => suggest([table(name, "id int!, created_at time")], site).leads[0].stream.kind)).toEqual(["Lead", "Waitlist", "Lead", "Contact form"]);
  });
  it("leaves the leads of your customers to them", () => {
    const plan = suggest([orgs, table("leads", "id uuid!, organization_id uuid > organizations, status text(new|won), created_at time", 9000)], site);
    expect(plan.leads).toEqual([]);
    expect(line(plan, "lead_created").on).toBe(true);
  });
});
