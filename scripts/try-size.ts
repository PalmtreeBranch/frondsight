/**
 * Tries a size of plan under full load, before anybody can buy it:
 *
 *     node scripts/try-size.ts 2000000 --yes
 *
 * In a database of its own it makes a site with so many events a month, and a hundred small sites beside it, each with a
 * customer of its own. It starts the app on that database, opens every page of the large site for 30 days and for 12 months,
 * opens those of the small ones without and with the large one beside them, and then sends page views while ten pages are open.
 * In the end it says whether the size has passed, and removes the database.
 *
 * It needs a build of the app, and a DATABASE_URL for the same Postgres that the service would have. What lies in the database
 * of that address is not touched. Nothing leaves this server, and nobody gets a mail. It takes all the power there is, so it
 * belongs on a server of its own, rented for a day: deploy/hosted/try-size.sh does all of it there, and docs/service.md says how.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { CEILING, HISTORY_MONTHS, LAUNCH_EVENTS, TRIAL_EVENTS } from "../lib/billing/plans.ts";
import { bytes, count, several } from "../lib/format.ts";

const USAGE = `node scripts/try-size.ts <events a month> [--months ${HISTORY_MONTHS}] [--minutes 10] [--keep] --yes

  --months   How far back the visits go. A size can be sold after a trial with ${HISTORY_MONTHS}, which is as long as we keep them.
  --minutes  How long page views are sent, at each of the two rates.
  --keep     Leaves the database there. The next trial of the same size and months begins with its pages, without filling it again.
  --yes      Begins. Without it you only read how much room it takes.`;

/** Measured: what an event takes up together with its share of a visit and of all indexes. And what a small customer has. */
const BYTES = 730, SMALL = 3_000, SMALLS = 100;
/** In seconds. The first page of all, for a month and for a year, and any other one. */
const LIMITS = { month: 5, year: 20, other: 20 };
/** A small customer may wait a quarter longer beside a large one. What is less than this nobody feels, in seconds. */
const SLOWER = 1.25, UNFELT = 0.3;
/** Page views a minute: what all sites of a customer may send together, and what they may in the month of a launch. */
const RATE = 6_000, LAUNCH_RATE = 10_000;
/** People who read the large site meanwhile, and for how long each of them looks at a page, in milliseconds. */
const READERS = 10, LOOKS = 5_000;
const PORT = 3_999, NAME = "frondsight_size", BASE = `http://127.0.0.1:${PORT}`, root = fileURLToPath(new URL("..", import.meta.url));

const say = (text = "") => console.log(text), stop = (text: string): never => { console.error(text); process.exit(1); };
const { values, positionals } = (() => { try { return parseArgs({ allowPositionals: true, options: { months: { type: "string" }, minutes: { type: "string" }, free: { type: "string" }, keep: { type: "boolean" }, yes: { type: "boolean" } } }); } catch (error) { return stop(`${(error as Error).message}\n\n${USAGE}`); } })();
const whole = (text: string | undefined, fallback: number, most: number) => { const number = text === undefined ? fallback : Number(text); return Number.isInteger(number) && number > 0 && number <= most ? number : stop(USAGE); };
const size = whole(positionals.length === 1 ? positionals[0].replace(/[,_]/g, "") : "none", 0, 50_000_000), months = whole(values.months, HISTORY_MONTHS, HISTORY_MONTHS), minutes = whole(values.minutes, 10, 120);

/* The database */

const { DATABASE_URL, DATABASE_HOST, DATABASE_PASSWORD = "" } = process.env;
if (!DATABASE_URL && !DATABASE_HOST) stop("DATABASE_URL is not set. Point it at the Postgres that is to be tried.");
const given = DATABASE_URL || `postgres://frondsight:${encodeURIComponent(DATABASE_PASSWORD)}@${DATABASE_HOST}/frondsight`;
const address = (database: string) => { const url = new URL(given); url.pathname = `/${database}`; return url.href; };
const connect = async (database: string) => { const client = new pg.Client({ connectionString: address(database) }); client.on("error", () => {}); await client.connect(); return client; };

/** The name of the large customer, once everything is there. */
const FILLED = `${size} events, ${months} months`, total = (size + SMALL * SMALLS) * months, room = total * BYTES;
// The way through deploy/hosted/try-size.sh knows how much of the disk is left. From here nobody can see that.
if (Number(values.free) < room * 1.1 + 2e9) stop(`${count(size)} events a month for ${several(months, "month")} take up about ${bytes(room)} with the small customers beside them, and 2 GB more while they are made. This disk has ${bytes(Number(values.free))} left.`);
say(`${count(size)} events a month for ${several(months, "month")}, and ${count(SMALL)} for each of ${SMALLS} small customers, are ${count(total)} events. Their database takes up about ${bytes(room)}, and while it is filled Postgres writes about 2 GB more beside it.`);
if (!values.yes) { say("\nNothing has been done yet. Add --yes to begin."); process.exit(0); }

const server = [join(root, "server.js"), join(root, ".next/standalone/server.js")].find(existsSync) ?? stop("There is no build of the app yet. Run: npm run build");
const own = await connect(decodeURIComponent(new URL(given).pathname.slice(1))).catch(error => stop(`The database did not answer: ${error.message}`));
// Everybody else on this server would feel it, and with the memory full of the trial for hours after it.
const live = process.env.HOSTED && (await own.query("select to_regclass('frondsight.workspaces') is not null as there")).rows[0].there ? (await own.query("select count(*)::int as n from frondsight.workspaces w where exists (select 1 from frondsight.workspace_members p where p.workspace_id = w.id)")).rows[0].n : 0;
if (live > 1) stop(`${count(live)} customers have their data on this server, and all of them would feel it. Rent a server like this one for a day, and try the size there.`);
let filled = false;
if ((await own.query("select 1 from pg_database where datname = $1", [NAME])).rowCount) {
  const before = await connect(NAME), empty = !(await before.query("select to_regnamespace('frondsight') as there")).rows[0].there;
  filled = !empty && !!(await before.query("select 1 from frondsight.workspaces where name = $1", [FILLED]).catch(() => null))?.rowCount;
  await before.end();
  if (!empty && !(filled && values.keep)) stop(`The database ${NAME} is still there from another trial. Remove it first: drop database ${NAME}`);
} else await own.query(`create database ${NAME}`).catch(error => stop(error.code === "42501" ? `The user in DATABASE_URL may not make a database. Whoever may can do it: create database ${NAME} owner ${decodeURIComponent(new URL(given).username)}` : error.message));

// The app gets settings of its own. Without a key there would be no plans and no launch. This one opens nothing, and whoever asks Stripe finds nobody there.
const secret = randomBytes(32).toString("hex"), data = await mkdtemp(join(tmpdir(), "frondsight-size-"));
const settings = { DATABASE_URL: address(NAME), HOSTED: "on", APP_SECRET: secret, PUBLIC_URL: BASE, BILLING_STRIPE_KEY: "sk_test_nobody", BILLING_STRIPE_WEBHOOK_SECRET: "whsec_nobody", CALL_INSTEAD: "https://api.stripe.com=http://127.0.0.1:1", TRUSTED_PROXY_HOPS: "1", PLACES: "off", DATA_DIR: data };
for (const key of Object.keys(process.env)) if (/^(DATABASE|SMTP|MAIL|BACKUP|BILLING|OPERATOR|SUPPORT|OWN_|SIGNUP|SCHEDULER|EXAMPLE)/.test(key) && !/^DATABASE_POOL/.test(key)) delete process.env[key];
Object.assign(process.env, settings);
const { sql, ready, pool } = await import("../lib/core/db.ts"), { makeIndexes } = await import("../lib/core/indexes.ts"), { hmac } = await import("../lib/core/secret.ts");
const db = await connect(NAME);

/* The end, however it comes */

let app: ChildProcess | undefined, ending = false;
async function close(): Promise<void> {
  const mine = app; app = undefined;
  if (!mine || mine.exitCode !== null || mine.signalCode !== null) return;
  await new Promise(resolve => { mine.once("exit", resolve); mine.kill(); });
}
async function end(code: number): Promise<never> {
  ending = true;
  await close(); await pool().end().catch(() => {}); await db.end().catch(() => {}); await rm(data, { recursive: true, force: true });
  if (values.keep && filled) say(`\nThe database ${NAME} is still there. The next trial with --keep begins with what lies in it. To remove it: drop database ${NAME}`);
  else await own.query(`drop database if exists ${NAME} with (force)`).catch(error => say(`The database ${NAME} could not be removed: ${error.message}`));
  await own.end().catch(() => {});
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { if (!ending) { say("\nStopping, and cleaning up."); void end(1); } });

/* What lies in it */

const START = new Date(); START.setUTCMonth(START.getUTCMonth() - months); START.setTime(Math.max(+START, Date.now() - months * 30.4 * 86_400_000));
const span = Date.now() - 3_600_000 - +START;
/** Three of ten events are visits, each with two pages or three. The rest is what accounts do in the product. A payment comes once a month from every fifth. */
const VISITS = 0.3, PAGES = 2.25, PER_ACCOUNT = 800;
const accountsOf = (events: number) => Math.max(20, Math.round((events * months) / PER_ACCOUNT));
/** Which accounts there are at a moment: they came one after the other. $4 is how many there are in the end, $5 when it all began, and $6 how long it went on, in seconds. */
const SOMEBODY = (at: string) => `1 + floor(random() * greatest(1, $4 * least(1, extract(epoch from ${at} - $5::timestamptz) / $6)))::int`;
const pick = (list: string[], random = "random()") => `(array[${list.map(one => `'${one}'`).join(",")}])[1 + floor(${random} * ${list.length})::int]`;
const PATHS = `case when random() < 0.6 then ${pick(["/", "/", "/", "/pricing", "/pricing", "/features", "/about", "/signup", "/app", "/app/projects", "/app/settings", "/changelog"])} when random() < 0.5 then '/blog/post-' || floor(random() ^ 2 * 400)::int else '/docs/page-' || floor(random() ^ 2 * 300)::int end`;

/** One month of a site. Everything goes in as it did in real life: in the order in which it happened, with all indexes in place. */
async function fillMonth(site: string, events: number, month: number): Promise<void> {
  const from = new Date(+START + (span / months) * month), to = new Date(+START + (span / months) * (month + 1)), people = accountsOf(events), values = [site, from, to, people, START, span / 1_000], visits = Math.round(events * VISITS);
  await db.query(`with v as materialized (
      select gen_random_uuid() as id, 'd' || md5($1 || floor(random() ^ 2 * ${visits * 0.8}) || date_trunc('day', at)) as visitor, at, case when random() < 0.125 then ${SOMEBODY("at")} end as account, 1 + floor(random() ^ 2 * 5)::int as pages, channel, ${PATHS} as path,
        ${pick(["US", "US", "DE", "GB", "FR", "SE", "IN", "BR", "NL", "ES"])} as country, ${pick(["Desktop", "Desktop", "Mobile"])} as device
      from (select $2::timestamptz + random() * ($3::timestamptz - $2::timestamptz) as at, ${pick(["Direct", "Direct", "Direct", "Organic search", "Organic search", "Referral", "Paid search", "Email", "Organic social"])} as channel from generate_series(1, ${visits})) x
    ), s as (
      insert into frondsight.sessions (id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, entry_path, exit_path, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, country, device, browser, os, hostname)
      select id, $1, visitor, 'user_' || account * 2, 'org_' || account, at, at + pages * interval '40 seconds', pages, path, path, channel, channel,
        case channel when 'Organic search' then 'google.com' when 'Referral' then 'site-' || floor(random() ^ 2 * 300)::int || '.example.com' when 'Organic social' then 'linkedin.com' end,
        case channel when 'Paid search' then 'google' when 'Email' then 'newsletter' end, case channel when 'Paid search' then 'cpc' when 'Email' then 'email' end, case when channel in ('Paid search', 'Email') then 'campaign-' || floor(random() * 40)::int end,
        country, device, ${pick(["Chrome", "Chrome", "Safari", "Firefox", "Edge"])}, ${pick(["Windows", "macOS", "iOS", "Android"])}, $1 || '.example.com'
      from v order by at)
    insert into frondsight.events (site_id, ts, received_at, name, source, visitor_id, session_id, user_id, account_id, path, hostname, country, device, dedupe_key)
      select $1, at + n * interval '40 seconds', at + n * interval '40 seconds', '$pageview', 'browser', visitor, id, 'user_' || account * 2, 'org_' || account, case n when 0 then path else ${PATHS} end, $1 || '.example.com', country, device, 'b:' || gen_random_uuid()
      from v, generate_series(0, pages - 1) n order by at + n * interval '40 seconds'`, values);
  await db.query(`insert into frondsight.events (site_id, ts, received_at, name, source, user_id, account_id, props, dedupe_key)
      select $1, at, at, ${pick(["project_created", "invite_sent", "report_exported", "login", "login", "login", "task_done", "task_done", "task_done", "file_uploaded", "settings_changed", "integration_added"])}, 'server', 'user_' || account * 2 + floor(random() * 2)::int, 'org_' || account,
        jsonb_build_object('plan', ${pick(["free", "pro", "team"])}, 'items', floor(random() * 40)::int), case when random() < 0.5 then 's:' || gen_random_uuid() end
      from (select at, ${SOMEBODY("at")} as account from (select $2::timestamptz + random() * ($3::timestamptz - $2::timestamptz) as at from generate_series(1, ${Math.round(events * (1 - VISITS * PAGES))})) x) y order by at`, values);
  await db.query(`insert into frondsight.events (site_id, ts, received_at, name, source, account_id, props, revenue, currency, dedupe_key)
      select $1, at, at, 'invoice_paid', 'stripe', 'org_' || account, jsonb_build_object('plan', 'Pro', 'customer', 'cus_' || account, 'payment', 'pi_' || md5($1 || account || $2), 'interval', 'month'), 49, 'EUR', 'st:in_' || md5($1 || account || $2)
      from (select account, $2::timestamptz + random() * ($3::timestamptz - $2::timestamptz) as at from generate_series(5, $4::int, 5) account where account <= $4 * least(1, extract(epoch from $2::timestamptz - $5::timestamptz) / $6)) x order by at`, values);
}
/** The accounts of a site, the events of their signups and what they pay for. */
async function fillAccounts(site: string, events: number): Promise<void> {
  const values = [site, accountsOf(events), START, span / 1_000], at = "$3::timestamptz + (n / $2::float8) * $4 * interval '1 second'";
  await db.query(`insert into frondsight.accounts (site_id, id, props, created_at, first_seen_at, last_seen_at, channel, auto_channel, landing_path, attributed_by, country, device, browser, os)
      select $1, 'org_' || n, jsonb_build_object('plan', ${pick(["free", "pro", "team"])}, 'team_size', floor(random() * 30)::int), at, at, least(now(), at + random() * (now() - at)), channel, channel, '/', 'visit', 'SE', 'Desktop', 'Chrome', 'macOS'
      from (select n, ${at} as at, ${pick(["Direct", "Organic search", "Referral", "Email"])} as channel from generate_series(1, $2::int) n) x`, values);
  await db.query(`insert into frondsight.users (site_id, id, account_id, first_seen_at, last_seen_at) select $1, 'user_' || n * 2 + k, 'org_' || n, at, at from (select n, ${at} as at from generate_series(1, $2::int) n) x, generate_series(0, 1) k`, values);
  await db.query(`insert into frondsight.events (site_id, ts, received_at, name, source, user_id, account_id, dedupe_key) select $1, at, at, 'signup_completed', 'server', 'user_' || n * 2, 'org_' || n, 's:signup-' || n from (select n, ${at} as at from generate_series(1, $2::int) n) x`, values);
  await db.query(`insert into frondsight.subscriptions (site_id, id, source, account_id, customer_id, plan, status, currency, monthly, started_at, ended_at) select $1, 'sub_' || n, 'stripe', 'org_' || n, 'cus_' || n, 'Pro', case when n % 4 = 0 then 'ended' else 'active' end, 'EUR', 49, at, case when n % 4 = 0 then least(now(), at + random() * (now() - at)) end from (select n, ${at} as at from generate_series(5, $2::int, 5) n) x`, values);
}
async function makeSite(site: string, events: number, member: string): Promise<void> {
  const { rows: [{ id }] } = await db.query("insert into frondsight.workspaces (name, trial_ends_at, self_lifted_at, created_at) values ($1, $2, $3, $2) returning id", [site, START, hasLaunch && site === "big" ? new Date() : null]);
  await db.query("insert into frondsight.billing (workspace_id, events, status, interval) values ($1, $2, 'active', 'month')", [id, Math.max(size, events)]);
  await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [id, member]);
  await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, signup_event, retention_months, setup_hidden, created_at) values ($1, $2, $1, array[$1 || '.example.com'], 'signup_completed', $3, true, $4)", [site, id, HISTORY_MONTHS, START]);
  await db.query("insert into frondsight.funnels (site_id, name, entity, ordering, window_hours, steps, position) values ($1, 'From the price list to the first project', 'mixed', 'sequential', 720, $2, 1)", [site, JSON.stringify([{ page: "/pricing" }, { event: "signup_completed" }, { event: "project_created" }, { event: "invoice_paid" }])]);
}
/** A launch makes room for more page views, though not for the largest sizes, which have that room anyway. */
const hasLaunch = Math.min(size * 10, LAUNCH_EVENTS) > size * CEILING;

/* The app */

const seconds = (from: number) => (performance.now() - from) / 1_000, time = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)} s`, quick = (value: number) => (value < 1 ? `${Math.round(value * 1_000)} ms` : time(value));
const log: string[] = [];
async function open(): Promise<void> {
  app = spawn(process.execPath, [server], { cwd: root, env: { ...process.env, NODE_ENV: "production", PORT: String(PORT), HOSTNAME: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  const mine = app; for (const stream of [mine.stdout!, mine.stderr!]) stream.on("data", chunk => { log.push(String(chunk).trimEnd()); if (log.length > 40) log.shift(); });
  mine.once("exit", () => { if (app === mine && !ending) { app = undefined; say(`The app has stopped. Its last words:\n${log.join("\n")}`); void end(1); } });
  for (let tries = 0; ; tries++) { if (await fetch(`${BASE}/api/health`).then(answer => answer.ok, () => false)) return; if (tries > 600) { say(`The app does not start:\n${log.join("\n")}`); await end(1); } await sleep(200); }
}
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let cookie = "";
/** Where the period has no part in it, the page is opened once. */
const PAGES_OF: [name: string, path: string, period: boolean][] = [["Overview", "", true], ["Sources", "/sources", true], ["Visits", "/visits", true], ["Events", "/events", true], ["Journeys", "/journeys", true], ["Funnels", "/funnels", true], ["Leads", "/leads", true], ["Revenue", "/revenue", true], ["Accounts", "/accounts", false], ["Retention", "/retention", false], ["Live", "/live", false], ["Bots", "/bots", true], ["Notes", "/notes", true]];
/** Opens a page as a browser would and waits for its last part. A part that failed or was too busy stands in the page and not in its status. */
async function look(site: string, path: string, range: string): Promise<{ took: number; wrong?: string }> {
  const from = performance.now();
  try {
    const answer = await fetch(`${BASE}/${site}${path}?range=${range}`, { headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(180_000) }), text = await answer.text(), took = seconds(from);
    return { took, ...(answer.status !== 200 ? { wrong: `answered ${answer.status}` } : /\$RX\(|data-dgst=/.test(text) ? { wrong: "could not make a part of it" } : text.includes("The reports are busy right now") ? { wrong: "was too busy" } : {}) };
  } catch (error) { return { took: seconds(from), wrong: `gave no answer (${(error as Error).name})` }; }
}
const median = (list: number[]) => list.toSorted((a, b) => a - b)[Math.floor((list.length - 1) / 2)], at = (list: number[], share: number) => list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0;
/** All pages of a small customer, one after the other. Each round takes another customer, because an answer is remembered for a moment. */
async function small(rounds: number): Promise<{ took: number; wrong: string[] }> {
  const sums: number[] = [], wrong: string[] = [];
  for (let round = 0; round < rounds; round++) {
    let sum = 0; const site = `small${1 + (next++ % SMALLS)}`;
    for (const [name, path] of PAGES_OF) { const seen = await look(site, path, "30d"); sum += seen.took; if (seen.wrong) wrong.push(`${name} of a small customer ${seen.wrong}`); }
    sums.push(sum);
  }
  return { took: median(sums), wrong };
}
let next = 0;
/** People who read the large site for as long as `work` goes on, each one page after the other. */
async function beside<T>(work: () => Promise<T>): Promise<{ result: T; opened: number; wrong: string[] }> {
  let on = true, opened = 0; const wrong: string[] = [];
  const reading = Promise.all(Array.from({ length: READERS }, async (_, reader) => {
    await sleep(LOOKS * reader / READERS);
    for (let i = reader; on; i++, await sleep(LOOKS)) { const [name, path] = PAGES_OF[i % PAGES_OF.length], seen = await look("big", path, i % 3 ? "30d" : "7d"); opened++; if (seen.wrong) wrong.push(`${name} ${seen.wrong}`); }
  }));
  const result = await work(); on = false; await reading;
  return { result, opened, wrong };
}

/** Sends page views at an even pace, and waits for no answer before the next one goes, as visitors do not either. */
async function send(rate: number): Promise<{ sent: number; stored: number; answers: Map<string, number>; took: number[] }> {
  const AGENTS = ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15", "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1", "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0"];
  const any = (most: number) => Math.floor(Math.random() * most), somebody = () => ({ ip: `${23 + any(60)}.${any(256)}.${any(256)}.${1 + any(254)}`, agent: AGENTS[any(AGENTS.length)] }), visitors = Array.from({ length: 2_000 }, somebody);
  const answers = new Map<string, number>(), took: number[] = [], waiting = new Set<Promise<void>>(), wanted = Math.round(rate * minutes), began = new Date(), from = performance.now(); let sent = 0;
  const one = async () => {
    // Four of ten are new. The others look at one more page.
    const who = any(visitors.length); if (Math.random() < 0.4) visitors[who] = somebody();
    const { ip, agent } = visitors[who], since = performance.now(), hit = { s: "big", n: "$pageview", u: `https://big.example.com/${["", "pricing", "features", `blog/post-${any(400)}`, `docs/page-${any(300)}`][any(5)]}`, ...(Math.random() < 0.3 && { r: "https://www.google.com/" }), k: randomUUID(), w: 1_280, vn: 1 };
    const answer = await fetch(`${BASE}/api/e`, { method: "POST", headers: { "content-type": "text/plain", "user-agent": agent, "x-forwarded-for": ip }, body: JSON.stringify(hit), signal: AbortSignal.timeout(60_000) }).then(async found => { await found.arrayBuffer(); return found.headers.get("x-frondsight") ?? String(found.status); }, error => (error as Error).name);
    took.push(seconds(since)); answers.set(answer, (answers.get(answer) ?? 0) + 1);
  };
  while (sent < wanted) {
    for (const due = Math.min(wanted, Math.floor(seconds(from) * rate / 60)); sent < due; sent++) { const going: Promise<void> = one().finally(() => waiting.delete(going)); waiting.add(going); }
    await sleep(20);
  }
  await Promise.all(waiting);
  const stored = (await db.query("select count(*)::int as n from frondsight.events where site_id = 'big' and source = 'browser' and received_at >= $1", [began])).rows[0].n as number;
  return { sent, stored, answers, took };
}

/* The trial */

try {
  if (!filled) { await ready(); await makeIndexes(); }
  await db.query("set synchronous_commit = off; set work_mem = '64MB'");
  const member = filled ? undefined : (await db.query("insert into frondsight.members (email, role) values ('trial@example.com', 'admin') returning id")).rows[0].id as string;
  if (member) {
    say(`\nMaking ${SMALLS} small customers with ${count(SMALL)} events a month each.`);
    for (let i = 1; i <= SMALLS; i++) { await makeSite(`small${i}`, SMALL, member); await fillAccounts(`small${i}`, SMALL); }
    for (let month = 0; month < months; month++) for (let i = 1; i <= SMALLS; i++) await fillMonth(`small${i}`, SMALL, month);
    await db.query("vacuum (analyze)");
  }
  const { rows: [who] } = await db.query("select id, session_epoch from frondsight.members where email = 'trial@example.com'"), body = Buffer.from(JSON.stringify({ m: who.id, e: who.session_epoch, x: Date.now() + 7 * 86_400_000 })).toString("base64url");
  cookie = `frondsight_session=${body}.${hmac(body, "session")}`;

  const faults: string[] = [];
  let alone: Awaited<ReturnType<typeof small>> | undefined;
  if (member) {
    say("Opening their pages, while nobody else is there.");
    await open(); await small(3); alone = await small(15); faults.push(...new Set(alone.wrong));
    await close();
    say(`Making the large site. Beginning at ${new Date().toISOString().slice(11, 16)} UTC.`);
    await makeSite("big", size, member); await fillAccounts("big", size);
    const from = performance.now();
    for (let month = 0; month < months; month++) { await fillMonth("big", size, month); if (month && !((month + 1) % Math.ceil(months / 8)) && month + 1 < months) say(`  ${month + 1} of ${months} months after ${several(Math.max(1, Math.round(seconds(from) / 60)), "minute")}.`); }
    await db.query("vacuum (analyze)");
    await db.query("update frondsight.workspaces set name = $1 where name = 'big'", [FILLED]);
    filled = true;
  }
  const { rows: [held] } = await db.query("select pg_database_size(current_database())::float8 as size, (select count(*)::float8 from frondsight.events where site_id = 'big') as events");
  say(`The database holds ${count(held.events)} events of the large site and takes up ${bytes(held.size)}.\n`);

  await open(); await small(3);
  const table: { name: string; month: number; year?: number }[] = [];
  for (const range of ["30d", "12m"] as const) for (const [i, [name, path, period]] of PAGES_OF.entries()) {
    if (range === "12m" && !period) continue;
    const { took, wrong } = await look("big", path, range), words = range === "30d" ? "for 30 days" : "for 12 months", limit = i ? LIMITS.other : range === "30d" ? LIMITS.month : LIMITS.year;
    if (range === "30d") table.push({ name, month: took }); else table[i].year = took;
    if (wrong) faults.push(`${name} ${words} ${wrong}`); else if (took > limit) faults.push(`${name} ${words} took ${time(took)}, and ${limit} is the limit`);
  }
  say(`${"".padEnd(12)}${"30 days".padStart(10)}${"12 months".padStart(12)}`);
  for (const { name, month, year } of table) say(`${name.padEnd(12)}${time(month).padStart(10)}${(year === undefined ? "" : time(year)).padStart(12)}`);

  const crowded = await beside(() => small(15)); faults.push(...new Set(crowded.result.wrong));
  if (alone) {
    say(`\nAll ${PAGES_OF.length} pages of a small customer take ${time(alone.took)} together, and ${time(crowded.result.took)} while ${READERS} people read the large site.`);
    if (crowded.result.took > alone.took * SLOWER && crowded.result.took - alone.took > UNFELT) faults.push(`a small customer waits ${time(crowded.result.took)} instead of ${time(alone.took)} beside the large one`);
  } else say(`\nAll ${PAGES_OF.length} pages of a small customer take ${time(crowded.result.took)} together while ${READERS} people read the large site. How long they take without it is only measured before the database is filled.`);

  for (const rate of hasLaunch ? [RATE, LAUNCH_RATE] : [RATE]) {
    const { result: { sent, stored, answers, took }, opened, wrong } = await beside(() => send(rate));
    say(`\n${count(rate)} page views a minute for ${several(minutes, "minute")}${rate === LAUNCH_RATE ? ", as on the day of a launch" : ""}: ${count(sent)} sent, ${stored === sent ? "all of them" : count(stored)} stored. Half of the answers came within ${quick(at(took, 0.5))}, all but one of a hundred within ${quick(at(took, 0.99))}. Meanwhile ${several(opened, "page")} were opened${wrong.length ? `, and ${count(wrong.length)} of them had a part missing` : ""}.`);
    if (stored !== sent) say(`  Answers: ${[...answers].map(([answer, times]) => `${answer} ${count(times)}`).join(", ")}.`);
    if (rate === RATE && stored < sent) faults.push(`${several(sent - stored, "page view")} of ${count(sent)} got lost at ${count(rate)} a minute`);
  }

  if (months < HISTORY_MONTHS) say(`\nThis was a trial with ${several(months, "month")}. A size can be sold after one with ${HISTORY_MONTHS}.`);
  say(faults.length ? `\nNot passed:\n${[...new Set(faults)].map(fault => `  - ${fault}.`).join("\n")}` : `\nPassed.${size > TRIAL_EVENTS && months === HISTORY_MONTHS ? " docs/service.md says how to put it up for sale." : ""}`);
  await end(faults.length ? 1 : 0);
} catch (error) {
  if (!ending) { console.error(error); await end(1); }
}
