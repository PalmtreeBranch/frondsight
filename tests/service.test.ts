/**
 * What takes several engines at once: people, plans, counting, reading from customers, care and deleting. Nothing of ours is
 * replaced here. Made up is only what stands outside: the Stripe that sells our plans and the one of a customer, the mail
 * server, the room on the disk, and the clock. The database of the customer is a second one of the same Postgres.
 */
import { createHmac } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Browser, form, signedIn } from "./signed-in.ts";
import { admin, from, hostedOn, keepInside, own, reset, sql, stop } from "./helpers.ts";
import { takeClock, turn } from "./clock.ts";
import { FakeBilling } from "./fake-billing.ts";
import { charge, customer, FakeStripe, invoice, price, seconds, subscription } from "./fake-stripe.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { everything } from "./races.ts";
import { expectCounted } from "./recount.ts";
import { front, leave, network } from "./strangers.ts";
import { askForSignup, joinWorkspace, signIn, welcome } from "../app/actions/auth.ts";
import { linkStripe, saveStripe, unlinkStripe } from "../app/actions/payments.ts";
import { invite } from "../app/actions/people.ts";
import { makeKey } from "../app/actions/keys.ts";
import { createSite, deleteSite, eraseAccount } from "../app/actions/site.ts";
import { deleteSource, saveSource } from "../app/actions/sources.ts";
import { POST as openBilling } from "../app/api/billing/webhook/route.ts";
import { GET as openCron } from "../app/api/cron/route.ts";
import { POST as openScript } from "../app/api/e/route.ts";
import { POST as openMcp } from "../app/api/mcp/route.ts";
import { POST as openStripe } from "../app/api/stripe/[site]/route.ts";
import { POST as openErase } from "../app/api/v1/erase/route.ts";
import { POST as openEvents } from "../app/api/v1/events/route.ts";
import { POST as openIdentify } from "../app/api/v1/identify/route.ts";
import { POST as openLeads } from "../app/api/v1/leads/route.ts";
import { GET as openReport } from "../app/api/v1/reports/[name]/route.ts";
import { POST as openSpend } from "../app/api/v1/spend/route.ts";
import { cancelPlan, changePlan, previewChange, refreshForPage, startCheckout } from "../lib/billing/billing.ts";
import { plans, type PlanId } from "../lib/billing/plans.ts";
import { planBanner, planView } from "../lib/billing/plan-view.ts";
import { setUpBilling } from "../lib/billing/setup.ts";
import { tallyEvents, toCount } from "../lib/ingest/event.ts";
import { stripeState } from "../lib/stripe/connect.ts";
import { listSources } from "../lib/sync/status.ts";
import { storing, usageByMonth, usageOf, written } from "../lib/usage/meter.ts";
import { closeWorkspace } from "../lib/workspace/close.ts";
import { standing } from "../lib/workspace/standing.ts";

// Whoever runs the tests may have a full disk, and the operator would be told of it in the middle of a story.
vi.mock("node:fs/promises", async original => { const real = await original<typeof import("node:fs/promises")>(); return { ...real, statfs: async (place: string) => ({ ...(await real.statfs(place)), blocks: 100, bfree: 50, bavail: 50 }) }; });

const HERE = "https://stats.example.com", START = new Date("2026-01-10T09:00:00Z"), MINUTE = 1 / 1_440, PASSWORD = "open-sesame", KEY = "rk_live_working1234567890", SECRET = "whsec_shop1234567890";
const SHOP = `${new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1)}_shop`, READER = own("test_reads"), ADDRESS = `postgres://${READER}:${PASSWORD}@db.example.com:5432/${SHOP}`;
/** The database of the customer, from the inside. */
async function inShop<T>(work: string | ((client: pg.Client) => Promise<T>)) {
  const url = new URL(process.env.TEST_DATABASE_URL!); url.pathname = `/${SHOP}`; const client = new pg.Client({ connectionString: url.href }); await client.connect();
  try { return typeof work === "string" ? await client.query(work) : await work(client); } finally { await client.end(); }
}
/** A hundredth of the events, so that a month is really full after some thousand rows. Whatever sells, counts or tells takes the number from this list. */
for (const plan of plans) plan.events /= 100;
const DROP = [`drop database if exists "${SHOP}" with (force)`, `drop role if exists ${READER}`];
let box: Mailbox;
beforeAll(async () => {
  for (const text of [...DROP, `create role ${READER} login password '${PASSWORD}'`, `create database "${SHOP}"`]) await admin(text);
  await inShop(`create table teams (id text primary key, name text, plan text); create table orders (id int primary key, team_id text, at timestamptz, amount numeric); create table logins (like orders including all); grant select on teams, orders, logins to ${READER}`);
  box = await openMailbox();
});
afterAll(async () => { await box.close(); for (const text of DROP) await admin(text); await stop(); });

let stripe: FakeBilling, shop: FakeStripe, off = () => {}, right = async () => {}, told: number, billed: Set<string>, opened: string[];
beforeEach(async () => {
  await written(true); await reset(); await keepInside(); right = await takeClock(START); await inShop("truncate teams, orders, logins; insert into teams values ('acme', 'Acme', 'pro'), ('globex', 'Globex', 'free')");
  box.letters.length = 0; told = 0; billed = new Set(); stripe = new FakeBilling(); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start(); process.env.CRON_SECRET = "around";
  off = hostedOn({ SMTP_URL: box.url, BILLING_STRIPE_ADDRESS: await stripe.start() }); await setUpBilling(() => {}); opened = network({ "db.example.com": ["8.8.8.8"] }, { "8.8.8.8": await front() }).opened;
});
afterEach(async () => { off(); await leave(); await stripe.stop(); await shop.stop(); delete process.env.STRIPE_API_URL; delete process.env.CRON_SECRET; vi.restoreAllMocks(); await right(); });

/* What people do */

interface Customer { person: Browser; email: string; id: string; site: string; write: string; read: string; knocks: number }
const tokenFor = (email: string) => /[?&]token=([\w-]+)/.exec(box.letters.findLast(letter => letter.to.includes(email))!.text)![1];
const done = async (answer: Promise<any>) => { const said = await answer; expect(said).toMatchObject({ ok: true }); return said; };
const addSite = async (person: Browser, workspace: string, name = "Acme") => (await person.run(() => createSite(null, form({ name, hostnames: `${name.toLowerCase()}.example.com`, timezone: "Europe/Stockholm", currency: "SEK", workspace })))).slice(1) as string;
/** Somebody comes along, makes a workspace with a site, and takes what a server and Claude need. */
async function signUp(name = "anna"): Promise<Customer> {
  const person = await signedIn(), email = `${name}@example.com`; await person.run(() => askForSignup(null, form({ email })));
  const id = (await person.run(() => welcome(null, form({ token: tokenFor(email), password: PASSWORD, company: "Acme AB", country: "Sweden", accepts: "on" })))).split("workspace=")[1], site = await addSite(person, id);
  await done(person.run(() => saveStripe(site, form({ secret: SECRET }))));
  return { person, email, id, site, write: (await done(person.run(() => makeKey(id, { name: "Server", rights: ["send", "bots", "spend", "notes", "erase"], sites: [site] })))).key, read: (await done(person.run(() => makeKey(id, { name: "Claude", rights: ["read", "visits", "money"], sites: [site] })))).key, knocks: 0 };
}
/** Nobody stays signed in for longer than 30 days. */
const signInAgain = async ({ person, email }: Customer) => { expect(await person.run(() => signIn(null, form({ email, password: PASSWORD })))).toMatch(/^\//); };
/** Pays in the checkout, and has not come back from there yet. */
const pay = async ({ id, email }: Customer, plan: PlanId) => stripe.pay(await startCheckout(id, plan, "month", email));
const buy = async (who: Customer, plan: PlanId) => { await pay(who, plan); await refreshForPage(who.id, "stripe"); };
/** Takes another plan for what the preview says, and gives that back in cents: what is charged now, and what it costs from then on. */
const take = async ({ id }: Customer, plan: PlanId) => { const seen = await previewChange(id, plan, "month"); expect(await changePlan(id, plan, "month", seen)).toBeUndefined(); return [seen.due, seen.then]; };

const orders = (more: object = {}) => ({ name: "orders", table: "public.orders", id: "id", cursor: "at", time: "at", event: "ordered", account: "team_id", ...more }), logins = { name: "logins", table: "public.logins", id: "id", cursor: "at", time: "at", event: "logged_in", account: "team_id" };
const mapping = (...events: object[]) => JSON.stringify({ accounts: [{ name: "teams", table: "public.teams", id: "id", account: "id", props: { plan: "plan" } }], events });
const connect = async ({ person, site }: Customer, ...events: object[]) => (await done(person.run(() => saveSource(site, null, { name: "Shop", url_env: ADDRESS, mapping: mapping(...events) })))).id as string;
/** So many rows of a table of the customer, one every so many minutes from this moment on. */
const rows = (table: string, count: number, since: string, minutes: number) => inShop(`insert into ${table} select n + (select count(*) from ${table}), case when n % 2 = 0 then 'acme' else 'globex' end, timestamptz '${since}' + n * interval '${minutes} minutes', 100 from generate_series(1, ${count}) n`);

/* What goes on by itself */

/** Stripe tells us everything that it has not told us yet. */
async function news() { while (told < stripe.events.length) { const { body, headers } = stripe.sent(stripe.events[told++]); expect((await openBilling(new Request(`${HERE}/api/billing/webhook`, { method: "POST", body, headers }))).status).toBe(200); } }
/** The work in the background goes round once, all of it. */
async function round() {
  const { sites } = await (await openCron(new Request(`${HERE}/api/cron`, { headers: { authorization: "Bearer around" } }))).json(); expect(sites.flatMap((site: { errors: string[] }) => site.errors)).toEqual([]);
  // It answers after five seconds, whether a read has come to its end or not. On a busy machine it has not.
  const running = globalThis as unknown as Record<string, Map<string, { done: Promise<void> }> | undefined>; await Promise.all(["__frondsightReads", "__frondsightStripe"].flatMap(name => [...(running[name]?.values() ?? [])]).map(read => read.done));
}
/** Why an amount for a part of a month may be off by one. */
const CENT = "It is counted to the second, and on a slow machine a cent of it is gone by then";
/** Ten in the morning of that day. Whatever is due by then has happened: at Stripe, and here. */
async function on(day: string) { await turn(new Date(`${day}T10:00:00Z`)); stripe.pass(0); await news(); await round(); }
/** So many events of this moment at once, the way a page of a database is stored. */
const many = ({ id, site }: Customer, count: number) => storing({ id: site, workspace_id: id }, async db => tallyEvents(db, (await db.query(`insert into frondsight.events (site_id, ts, name, source, account_id) select $1, now(), 'opened', 'server', 'acme' from generate_series(1, $2::int) ${toCount("events", false)}`, [site, count])).rows), { together: true });

/* What there is to see */

/** Whoever knocks without a session. What the counts are waited for after an answer is left out, because `written` does it. */
const stranger = new Browser(); stranger.finishes = false;
const inside = async ({ site }: Customer) => (await sql<{ events: number; views: number }>("select count(*) as events, count(*) filter (where source = 'browser') as views from frondsight.events where site_id = $1", [site]))[0];
/** Knocks at every door with something new, and says what came of it. Those that do the same have to answer the same. `stored` is how many events there are afterwards that were not there before. */
async function doors(who: Customer) {
  const n = ++who.knocks, now = new Date(), before = await inside(who), post = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const writes = { authorization: `Bearer ${who.write}` }, reads = { authorization: `Bearer ${who.read}` }, all = (answers: string[]) => { expect([...new Set(answers)]).toHaveLength(1); return answers[0]; };
  const says = async (answer: Response) => (answer.status === 200 ? "open" : `${answer.status} ${(await answer.json()).error}`), send = async (route: any, address: string, body: unknown) => says(await stranger.ask(route, address, {}, post(body, writes)));
  const paid = JSON.stringify({ id: `evt_${who.site}${n}`, object: "event", type: "invoice.paid", created: seconds(now), livemode: true, data: { object: { id: `in_${who.site}${n}`, object: "invoice", amount_paid: 5_000, currency: "sek", customer: "cus_walk_in", created: seconds(now) } } }), sign = createHmac("sha256", SECRET).update(`${seconds(now)}.${paid}`).digest("hex");
  const view = await stranger.ask(openScript as any, "/api/e", {}, { method: "POST", headers: from(`203.0.113.${n}`), body: JSON.stringify({ s: who.site, n: "$pageview", u: "https://acme.example.com/", k: `knock-${n}`.padEnd(12, "-") }) });
  const bill = await stranger.ask(openStripe as any, `/api/stripe/${who.site}`, { site: who.site }, { method: "POST", headers: { "stripe-signature": `t=${seconds(now)},v1=${sign}` }, body: paid }), told = await bill.json();
  const tool = await stranger.ask(openMcp as any, "/api/mcp", {}, post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_overview", arguments: {} } }, reads)), said = await tool.json();
  const key = all([await send(openEvents, "/api/v1/events", { event: "ordered", accountId: "acme" }), await send(openLeads, "/api/v1/leads", { id: n, kind: "Demo", accountId: "acme" }), await send(openIdentify, "/api/v1/identify", { accountId: "acme", accountProps: { plan: "pro" } }), await send(openSpend, "/api/v1/spend", { date: now.toISOString().slice(0, 10), channel: "Paid search", amount: 5 })]); await written(true); const after = await inside(who);
  return {
    script: `${view.status} ${after.views > before.views ? "counted" : "not counted"}`, payments: `${bill.status} ${told.result ?? told.error}`, key, erase: await send(openErase, "/api/v1/erase", { accountId: "nobody" }), reports: await says(await stranger.ask(openReport as any, "/api/v1/reports/get_overview", { name: "get_overview" }, { headers: reads })),
    claude: tool.status === 200 ? (said.result.isError ? said.result.content[0].text : "open") : `${tool.status}`, stored: after.events - before.events,
  };
}
/** What came since the last look, by who got it. */
const mail = () => box.letters.splice(0).map(letter => `${letter.to}: ${letter.headers.subject}`);
/** What was charged since the last look, in cents. */
const charged = () => [...stripe.invoices.values()].filter(({ id, status }) => status === "paid" && !billed.has(id) && billed.add(id)).map(({ amount_paid }) => amount_paid as number).filter(Boolean);
/** All that somebody can see of where a workspace stands. Whatever happened before, what was counted is what is there. */
async function look(who: Customer) {
  const mails = mail(), { state, until, cancels } = await standing(who.id), view = await planView(who.id, "admin"), banner = await planBanner(who.id, "admin"), viewer = await planBanner(who.id, "viewer"), open = await doors(who); await expectCounted(who.id);
  if (banner) expect(banner.step?.href).toBe(`/workspace/${who.id}?tab=plan`);
  return { state: [state, until?.toISOString().slice(0, 10), cancels && "cancels"].filter(Boolean).join(" "), title: view.title, facts: view.facts, month: view.month?.text, steps: view.steps.map(step => step.does).join(" "), banner: banner && [banner.text, banner.step?.label], viewer: viewer?.text, mails, charged: charged(), doors: open };
}

/** How many events count where: of the time before the workspace was made, and of each month since. Behind it what was turned away. */
const used = async ({ id }: Customer) => { const { past } = await usageOf(id); return [past, ...(await usageByMonth(id)).map(({ month, events, refused }) => `${month}: ${events}${refused ? `, ${refused} refused` : ""}`)]; };

const OPEN = { script: "202 counted", key: "open", payments: "200 recorded", erase: "open", reports: "open", claude: "open", stored: 4 }, QUIET = { month: undefined, steps: "", banner: null, viewer: undefined, mails: [], charged: [], doors: OPEN };
/** Nobody outside can read at the script how a customer stands, so its answer is the same. What asks to forget somebody is always heard. */
const SHUT = { ...OPEN, script: "202 not counted", stored: 0 };
const locked = (what: "plan" | "trial") => `The ${what} of this workspace has ended. Its reports open as soon as an admin chooses a plan.`;
const over = (what: "plan" | "trial") => ({ ...SHUT, key: `402 The ${what} of this workspace has ended, so nothing is taken in any more. An admin can choose a plan.`, payments: "200 refused", reports: `402 ${locked(what)}`, claude: locked(what) });

describe("a customer, from the first day to the last", () => {
  it("is told the same on the page, in the mail and at every door, and what is said beforehand is what comes", async () => {
    const acme = await signUp(), { person: anna, id, site } = acme; await round();
    const TRIAL = "The trial runs until 24 Jan 2026. After that the reports close until an admin chooses a plan.", trial = {
      ...QUIET, state: "trial 2026-01-24", title: "Trial", facts: ["The trial runs until 24 Jan 2026, with 1,000,000 events a month. After that the reports close until an admin chooses a plan. Events are taken in until 7 Feb 2026, and what is stored is deleted on 25 Mar 2026."], banner: [TRIAL, "Choose a plan"], viewer: TRIAL,
    };
    expect(await look(acme)).toEqual({ ...trial, month: "0 of 1,000,000 events this month.", mails: ["anna@example.com: Finish signing up for FrondSight"] });

    // A colleague comes in, and two years of orders and two payments of before. The payment that knocked at the door is unknown to that account, so somebody has said what becomes of it.
    await on("2026-01-11"); await done(anna.run(() => invite(id, { email: "berit@example.com", role: "viewer", sites: null }))); const berit = await signedIn(); expect(await berit.run(() => joinWorkspace(null, form({ token: tokenFor("berit@example.com"), password: PASSWORD })))).toBe(`/${site}`);
    await rows("orders", 729, "2024-01-11T08:00:00Z", 1_440); const database = await connect(acme, orders()); shop.add("/v1/products", { id: "prod_pro", object: "product", name: "Pro", created: seconds("2025-01-01") });
    const pro = shop.add("/v1/prices", price(10_000, { product: "prod_pro" })), plan = shop.add("/v1/subscriptions", subscription(shop.add("/v1/customers", customer("2025-12-01", { account_id: "acme" })), [[pro]], "2025-12-05"));
    shop.add("/v1/invoices", ...[["2025-12-05", "2026-01-05"], ["2026-01-05", "2026-02-05"]].map(([start, end]) => invoice(plan, [{ amount: 10_000, from: start, to: end, price: pro }]))); expect(await anna.run(() => linkStripe(site, form({ key: KEY })))).toMatchObject({ ok: true, others: 1 }); await done(anna.run(() => linkStripe(site, form({ key: KEY, old: "keep" }))));
    await round(); expect((await listSources(site)).map(source => [source.doing, source.warnings])).toEqual([["read", []]]); expect(await stripeState(site)).toMatchObject({ error: null, payments: 3, subscriptions: 1, left: 0 });
    // What happened before the first day uses up nothing of the month.
    expect(await look(acme)).toEqual({ ...trial, month: "4 of 1,000,000 events this month.", mails: ["berit@example.com: You are invited to a workspace on FrondSight"] });

    // Nobody loses a day of the trial by buying early, and nobody is reminded who has bought.
    await on("2026-01-13"); await buy(acme, "starter"); await news();
    expect(await look(acme)).toEqual({ ...QUIET, state: "active 2026-01-24", title: "1,000 events a month", facts: ["The plan with 1,000 events is paid by the month. The first payment is on 24 Jan 2026, and nothing is charged before."], steps: "cancel portal", month: "8 of 1,000 events this month." });
    await on("2026-01-22"); await on("2026-01-24");
    expect(await look(acme)).toEqual({ ...QUIET, state: "active 2026-02-24", title: "1,000 events a month", facts: ["The plan with 1,000 events is paid by the month. It renews on 24 Feb 2026."], steps: "cancel portal", month: "12 of 1,000 events this month.", charged: [625] });

    // Three times what the plan holds, and a little more. Payments still find room, or a sum would have holes.
    await on("2026-02-10"); await many(acme, 3_010); await round(); const full = "3,010 events this month, and the plan holds 1,000. What your servers send and what is read from your databases is turned away until 1 Mar 2026. Visits are still counted, up to 10,000 events.";
    expect(await look(acme)).toEqual({
      ...QUIET, state: "active 2026-02-24", title: "1,000 events a month", facts: ["The plan with 1,000 events is paid by the month. It renews on 24 Feb 2026."], steps: "cancel portal", month: full, banner: [full, "Choose a larger plan"], viewer: `${full} An admin can choose a larger plan.`, mails: ['anna@example.com: "Acme AB" takes in nothing more from your servers until 1 March 2026'],
      doors: { ...SHUT, script: "202 counted", key: "402 This workspace has taken in far more than its plan holds, so nothing more is taken in until 1 March. An admin can choose a larger plan.", stored: 2 },
    });
    // 7 euros more for the 14 days that are left of 31, and a quarter of it on top for taxes. The doors are open with the answer of Stripe, before anything goes round.
    const more = await take(acme, "growth"); expect(more[1]).toBe(1_500); expect(Math.abs(more[0] - 394), CENT).toBeLessThanOrEqual(1);
    expect(await look(acme)).toEqual({ ...QUIET, state: "active 2026-02-24", title: "5,000 events a month", facts: ["The plan with 5,000 events is paid by the month. It renews on 24 Feb 2026."], steps: "cancel portal", month: "3,012 of 5,000 events this month.", charged: [more[0]] });

    // A smaller one, once the month that needed the larger one is over. What is paid already is credit.
    await on("2026-02-24"); await on("2026-03-05"); const less = await take(acme, "starter"); expect(less[1]).toBe(625);
    expect(Math.abs(less[0] + 592), CENT).toBeLessThanOrEqual(1);
    // The page view in that full month made room for a launch, and whoever runs the service hears of it.
    expect(box.letters.map(({ text }) => text).join("\n")).toMatch(/Workspace [\w-]+ went far beyond its plan in 2026-02, so visits to its sites are counted up to 10,000 events in that month\./);
    expect(await look(acme)).toEqual({ ...QUIET, state: "active 2026-03-24", title: "1,000 events a month", facts: ["The plan with 1,000 events is paid by the month. It renews on 24 Mar 2026."], steps: "cancel portal", month: "0 of 1,000 events this month.", charged: [1_500], mails: ["support@example.com: Something needs a look"] });

    await on("2026-03-20"); await cancelPlan(id);
    expect(await look(acme)).toEqual({ ...QUIET, state: "active 2026-03-24 cancels", title: "1,000 events a month", facts: ["The plan with 1,000 events was cancelled and ends on 24 Mar 2026. Until then everything stays as it is. After that the reports close until an admin chooses a plan. Events are taken in until 7 Apr 2026, and what is stored is deleted on 23 May 2026."], steps: "keep portal", month: "4 of 1,000 events this month." });
    await on("2026-03-24"); const ended = "The plan with 1,000 events has ended, so the reports are closed.";
    expect(await look(acme)).toEqual({
      ...QUIET, state: "ended", title: "The plan with 1,000 events has ended", facts: ["The reports are closed until an admin chooses a plan.", "Events are taken in until 7 Apr 2026.", "What is stored is kept until 23 May 2026, and then deleted."], steps: "portal", month: "8 of 1,000 events this month.",
      banner: [`${ended} Events are taken in until 7 Apr 2026.`, "Choose a plan"], viewer: `${ended} Events are taken in until 7 Apr 2026. An admin can choose a plan.`, mails: ['anna@example.com: The plan of "Acme AB" has ended'], doors: { ...OPEN, reports: `402 ${locked("plan")}`, claude: locked("plan") },
    });
    await on("2026-04-08"); const kept = `${ended} What is stored is kept until 23 May 2026, and then deleted.`;
    expect(await look(acme)).toEqual({
      ...QUIET, state: "ended", title: "The plan with 1,000 events has ended", facts: ["The reports are closed until an admin chooses a plan.", "No events have been taken in since 7 Apr 2026.", "What is stored is kept until 23 May 2026, and then deleted."], steps: "portal",
      banner: [kept, "Choose a plan"], viewer: `${kept} An admin can choose a plan.`, mails: ['anna@example.com: "Acme AB" takes in no more visits and events'], doors: over("plan"),
    });

    // Comes back, and pays less what was left over.
    await on("2026-04-20"); await buy(acme, "growth");
    expect(await look(acme)).toEqual({ ...QUIET, state: "active 2026-05-20", title: "5,000 events a month", facts: ["The plan with 5,000 events is paid by the month. It renews on 20 May 2026."], steps: "cancel portal", month: "0 of 5,000 events this month.", charged: [1_500 + less[0]] });

    // Leaves for good. What is paid at Stripe ends with it, and nobody can tell from outside that there was ever anything here.
    await on("2026-05-02"); await closeWorkspace(id, "anna@example.com"); expect([...stripe.subscriptions.values()].map(sub => [sub.status, sub.cancel_at_period_end])).toEqual([["canceled", true], ["active", true]]);
    const write = `401 Send a key: "Authorization: Bearer fs_...". You make one under Settings, API and assistants. One that was revoked, that ended, or whose maker is gone opens nothing.`, read = write;
    expect(await look(acme)).toEqual({ ...QUIET, state: "closed", title: "This workspace no longer exists.", facts: [], mails: ['anna@example.com: The workspace "Acme AB" was deleted'], doors: { script: "404 not counted", payments: "400 The signature does not match.", key: write, erase: write, reports: read, claude: "401", stored: 0 } });
    await on("2026-05-10"); expect(mail()).toEqual(['anna@example.com: The workspace "Acme AB" is deleted']); expect(charged()).toEqual([]); expect([...stripe.subscriptions.values()].map(sub => sub.status)).toEqual(["canceled", "canceled"]);
    // What is kept: what was agreed on, who had a trial, what was deleted, and two people who can still sign in. The rest is about this install.
    // The note about the launch names nobody, and goes by itself after a while.
    const left = await everything(); expect(Object.keys(left).filter(table => left[table].length)).toEqual(["agreements", "chores", "leases", "members", "migrations", "operator_notes", "removed", "trials"]); expect(left.operator_notes.join()).not.toContain("Acme");
    expect(Object.keys(left).filter(table => left[table].some(row => row.includes(site)))).toEqual(["removed"]);
    await on("2026-08-10"); expect(await sql("select email from frondsight.members")).toEqual([]);
  }, 120_000);
});

describe("a month that is really full", () => {
  const FULL = "This workspace has taken in far more than its plan holds, so nothing more is taken in until 1 March. An admin can choose a larger plan.";
  it("stops the read of a database in its middle, until something is given back or there is a larger plan", async () => {
    const acme = await signUp(), { person: anna, site } = acme, doing = async () => (await listSources(site)).map(source => [source.doing, ...source.warnings]); await buy(acme, "starter"); await on("2026-01-24");
    // 39 orders are from before the workspace was made, 301 from January, and 4,500 from the ten days of February, which has room for 3,000. A page has a thousand.
    await rows("orders", 40, "2025-12-01T08:00:00Z", 1_440); await rows("orders", 300, "2026-01-10T12:00:00Z", 60); await rows("orders", 4_500, "2026-02-01T00:00:00Z", 3); await rows("logins", 600, "2026-02-01T00:00:00Z", 10);
    await on("2026-02-10"); await signInAgain(acme); const source = await connect(acme, orders(), logins), change = (...events: object[]) => done(anna.run(() => saveSource(site, source, { name: "Shop", url_env: ADDRESS, mapping: mapping(...events), forget: true })));
    await round(); expect(await doing()).toEqual([["stopped", FULL]]); expect(await used(acme)).toEqual([39, "2026-01: 301", "2026-02: 3660"]); expect((await look(acme)).doors).toEqual({ ...SHUT, script: "202 counted", key: `402 ${FULL}`, stored: 2 });
    // Without that line there is room again at once, also for the one that comes after it.
    await change(logins); expect(await used(acme)).toEqual([0, "2026-01: 0", "2026-02: 2, 2 refused"]); expect(await look(acme)).toMatchObject({ banner: null, doors: OPEN });
    await round(); expect(await doing()).toEqual([["read"]]); expect(await used(acme)).toEqual([0, "2026-01: 0", "2026-02: 606, 2 refused"]);
    await change(orders(), logins); await round(); expect(await doing()).toEqual([["stopped", FULL]]); expect((await used(acme))[2]).toBe("2026-02: 3266, 2 refused");
    // It goes on where it stopped.
    await take(acme, "growth"); await turn(3 * MINUTE); await round(); expect(await doing()).toEqual([["read"]]); expect(await used(acme)).toEqual([39, "2026-01: 301", "2026-02: 5106, 2 refused"]); expect((await look(acme)).doors).toEqual(OPEN);
    expect(await done(anna.run(() => deleteSource(site, source, true)))).toMatchObject({ events: 5_440 }); expect(await used(acme)).toEqual([0, "2026-01: 0", "2026-02: 10, 2 refused"]); expect(await look(acme)).toMatchObject({ banner: null, doors: OPEN });
  }, 60_000);
  it("leaves out payments of a month that is over, and brings them in with a larger plan", async () => {
    const acme = await signUp(), { person: anna, site } = acme, SANDBOX = "rk_test_working1234567890"; await buy(acme, "starter"); await on("2026-01-24"); shop.keys.add(SANDBOX);
    const names = async () => (await sql("select ts, name from frondsight.events where site_id = $1 and source = 'stripe' order by ts, name", [site])).map(({ ts, name }) => `${ts.toISOString().slice(0, 10)} ${name}`), says = async () => { const { stopped, error, left, payments, subscriptions } = (await stripeState(site))!; return { stopped, error, left, payments, subscriptions }; };
    shop.add("/v1/charges", charge(1_000, "2025-12-20"), charge(2_000, "2026-01-20"), charge(3_000, "2026-02-03"), charge(4_000, "2026-02-05"), charge(5_000, "2026-03-01")); shop.add("/v1/products", { id: "prod_pro", object: "product", name: "Pro", created: seconds("2025-01-01") });
    shop.add("/v1/subscriptions", subscription(shop.add("/v1/customers", customer("2026-02-01", { account_id: "acme" })), [[shop.add("/v1/prices", price(10_000, { product: "prod_pro" }))]], "2026-02-04"));
    // Payments have room for 10,000 more than everything else, so that a sum has no holes. Whoever connects an account in a month that is really full waits for the next one.
    await on("2026-02-10"); await signInAgain(acme); await many(acme, 13_000); await done(anna.run(() => linkStripe(site, form({ key: SANDBOX })))); await round(); expect(await says()).toEqual({ stopped: true, error: FULL, left: 0, payments: 0, subscriptions: 0 });
    // Then February stays without payments. When a subscription began is what every later month goes by, so that is never left out.
    await on("2026-03-02"); expect(await says()).toEqual({ stopped: false, error: null, left: 2, payments: 3, subscriptions: 1 }); expect(await names()).toEqual(["2025-12-20 payment_received", "2026-01-20 payment_received", "2026-02-04 subscription_started", "2026-03-01 payment_received"]);
    expect(await used(acme)).toEqual([1, "2026-01: 1", "2026-02: 13001, 2 refused", "2026-03: 1"]); await expectCounted(acme.id);
    await take(acme, "growth"); await turn(31 * MINUTE); await round(); expect(await says()).toEqual({ stopped: false, error: null, left: 0, payments: 5, subscriptions: 1 }); expect(await used(acme)).toEqual([1, "2026-01: 1", "2026-02: 13003", "2026-03: 1"]); await expectCounted(acme.id);
    // It was a sandbox. With the key of the real account goes all that came from there, and what is real stays when that key goes as well.
    for (const list of shop.lists.values()) list.length = 0; shop.add("/v1/charges", charge(7_000, "2026-02-20")); await done(anna.run(() => linkStripe(site, form({ key: KEY })))); expect(await names()).toEqual([]); expect(await used(acme)).toEqual([0, "2026-01: 0", "2026-02: 13000", "2026-03: 0"]);
    await round(); await done(anna.run(() => unlinkStripe(site))); expect(await names()).toEqual(["2026-02-20 payment_received"]); expect(await used(acme)).toEqual([0, "2026-01: 0", "2026-02: 13001", "2026-03: 0"]); await expectCounted(acme.id);
  }, 60_000);
});

describe("a payment for a workspace that takes in nothing any more", () => {
  const back = ({ id }: Customer) => refreshForPage(id, "stripe"), lost = async () => { told = stripe.events.length; await turn(60 * MINUTE); await round(); };
  it.each<[string, (who: Customer) => Promise<unknown>, (who: Customer) => Promise<unknown>]>([
    ["at once when somebody comes back from the checkout before Stripe has told us", back, news], ["at once when Stripe tells us before somebody comes back", news, back], ["within the hour when nobody comes back and Stripe is not heard", lost, back],
  ])("opens every door %s", async (_, first, then) => {
    const acme = await signUp(), runs = { ...QUIET, state: "active 2026-03-08", title: "1,000 events a month", facts: ["The plan with 1,000 events is paid by the month. It renews on 8 Mar 2026."], steps: "cancel portal" }; await on("2026-01-24"); await on("2026-02-08"); mail();
    // How a workspace stands is remembered for some seconds, and that must not hold up whoever has just paid.
    await pay(acme, "starter"); expect(await doors(acme)).toEqual(over("trial")); await first(acme); expect(await look(acme)).toEqual({ ...runs, month: "0 of 1,000 events this month.", charged: [625] });
    // Whoever says it second changes nothing.
    await then(acme); await round(); expect(await look(acme)).toEqual({ ...runs, month: "4 of 1,000 events this month." }); expect(stripe.subscriptions.size).toBe(1);
  }, 60_000);
});
