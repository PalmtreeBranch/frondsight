import { describe, expect, it } from "vitest";
import type { Column, Table } from "../lib/sync/catalog.ts";
import { compare } from "../lib/sync/compare.ts";
import { parseMapping, type EventStream, type Mapping } from "../lib/sync/mapping.ts";
import { atTime, customerTables, followable, freeName, keepable, merge, singular, snake, suggest, testColumns, type Site, type Suggestion } from "../lib/sync/suggest.ts";
import { conditionWords, describeAccount, describeEvent, eventLabel, isOpen, sayOnce } from "../lib/sync/words.ts";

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
const checked = (plan: Suggestion) => parseMapping(JSON.parse(JSON.stringify({ accounts: plan.accounts.map(item => item.stream), events: plan.events.map(item => item.stream) })));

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
  it("has nothing to say about an empty database", () => { expect(suggest([], site)).toEqual({ table: null, accounts: [], events: [] }); });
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
    const all = followable([...saas, table("exchange_rates", "id int!, day time, rate num"), table("reactions", "comment_id uuid > comments, created_at time")], "public.organizations", site);
    expect(all.get("public.api_keys")).toMatchObject({ stream: { account: "organization_id", event: "api_key_created" } });
    expect(all.get("public.exchange_rates")).toEqual({ missing: "customer" });
    expect(all.get("public.reactions")).toEqual({ missing: "key" });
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
