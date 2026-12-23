/**
 * A service with customers in it, to click through on your own machine: a workspace in every state, people to sign in as, every
 * mail that goes out, and a made-up Stripe where plans are paid. Nothing in it is real, and nothing leaves this machine.
 *
 *   npm run build && node tests/play.ts 4200    the app on port 4200. The page on port 4201 has everything else on it
 *   node tests/play.ts 4200 --dev               with `next dev` in place of the build, so a change shows at once
 *   node tests/play.ts 4200 --keep              goes on with what is there from the last time
 *
 * It needs a Postgres, and makes a database of its own there for each port, anew every time. PLAY_DATABASE_URL names another
 * one, with "play" or "test" in its name, because everything in it is deleted. Ctrl+C stops all of it.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { FakeBilling } from "./fake-billing.ts";
import { openMailbox, type Letter } from "./mailbox.ts";
import type { WorkspaceRow } from "../lib/workspace/standing.ts";

const [flags, words] = [process.argv.slice(2).filter(word => word.startsWith("-")), process.argv.slice(2).filter(word => !word.startsWith("-"))];
const PORT = Number(words[0] ?? 4200), ROOT = fileURLToPath(new URL("..", import.meta.url)), dev = flags.includes("--dev"), keep = flags.includes("--keep");
const fail = (text: string): never => { console.error(text); process.exit(1); };
if (words.length > 1 || flags.some(flag => !["--dev", "--keep"].includes(flag)) || !Number.isInteger(PORT) || PORT < 1024 || PORT > 65_000) fail("Usage: node tests/play.ts [port] [--dev] [--keep]");
if (!dev && !existsSync(`${ROOT}.next/standalone/server.js`)) fail("There is no build yet. Run: npm run build. Or use --dev, which needs none.");

const DATABASE = new URL(process.env.PLAY_DATABASE_URL || `postgres://postgres:postgres@127.0.0.1:5432/frondsight_play_${PORT}`), name = DATABASE.pathname.slice(1);
if (!/^[a-z0-9_]*(play|test)[a-z0-9_]*$/.test(name)) fail("The name of the database has to contain \"play\" or \"test\", and may only have small letters, digits and underscores, because everything in it is deleted.");

/** Everybody has this one. */
const PASSWORD = "open-sesame", APP = `http://localhost:${PORT}`, HERE = `http://localhost:${PORT + 1}`;
const mailbox = await openMailbox(), billing = new FakeBilling();

/** Every setting of a service. The app gets these and none of yours. */
const SETTINGS: Record<string, string> = {
  HOSTED: "on", PUBLIC_URL: APP, PORT: String(PORT), HOSTNAME: "127.0.0.1", DATABASE_URL: DATABASE.href, APP_SECRET: "made-up-and-the-same-every-time-on-every-machine",
  SMTP_URL: mailbox.url, MAIL_FROM: "FrondSight <stats@example.com>", SUPPORT_EMAIL: "support@example.com",
  OPERATOR_NAME: "Acme AB", OPERATOR_ADDRESS: "Example Street 1, 111 22 Stockholm, Sweden", OPERATOR_NUMBER: "556000-0000, Swedish Companies Registration Office", OPERATOR_VAT: "SE556000000001", OPERATOR_LAW: "Sweden",
  DATA_REGION: "Germany", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers and backups; Example Mail Inc. | United States | Sending email | EU-US Data Privacy Framework", BACKUP_DAYS: "35", OUTGOING_IP: "203.0.113.10",
  BILLING_STRIPE_KEY: billing.key, BILLING_STRIPE_WEBHOOK_SECRET: billing.secret, BILLING_STRIPE_ADDRESS: await billing.start(PORT + 2).catch(() => fail(`Something listens on port ${PORT + 2} already. Choose another port.`)),
};
// The parts of the product that are used in here read them too.
Object.assign(process.env, SETTINGS);

if (!keep) {
  const server = new pg.Client({ connectionString: Object.assign(new URL(DATABASE), { pathname: "/postgres" }).href });
  await server.connect().catch(error => fail(`There is no Postgres at ${DATABASE.host}: ${error.message}. PLAY_DATABASE_URL says where to look.`));
  await server.query(`drop database if exists ${name} with (force)`); await server.query(`create database ${name}`); await server.end();
}
const { pool, ready, sql, tx } = await import("../lib/core/db.ts"), { makeIndexes } = await import("../lib/core/indexes.ts"), { hashPassword, hmac } = await import("../lib/core/secret.ts");
const { standingOf, WORKSPACE } = await import("../lib/workspace/standing.ts");
await ready(); await makeIndexes();

interface Place { /** Its admin is admin@<key>.example.com, its viewer viewer@<key>.example.com, and its site <key>-site. */ key: string; name: string; about: string; /** Its age in days. */ age: number; sites?: number }
const PLACES: Place[] = [
  { key: "trial", name: "Trial", about: "In its trial, which ends in 10 days.", age: 4 },
  { key: "last-days", name: "Last days", about: "In its trial, which ends the day after tomorrow.", age: 12 },
  { key: "active", name: "Active", about: "Pays for Growth by the month. More people than two are in here.", age: 60 },
  { key: "two-sites", name: "Two sites", about: "Pays for Scale by the year, and has two sites. both@example.com is an admin here and a viewer in Active.", age: 60, sites: 2 },
  { key: "cancelled", name: "Cancelled", about: "Its plan is cancelled, and runs until the end of what was paid.", age: 60 },
  { key: "gift", name: "Gift", about: "Has Growth for free, for five more days.", age: 60 },
  { key: "over", name: "Over", about: "Pays for Starter, and has taken in far more than that this month.", age: 60 },
  { key: "full", name: "Full", about: "Pays for Starter. This month is full, so events are turned away.", age: 60 },
  { key: "past-due", name: "Past due", about: "Growth, but the last payment did not come through.", age: 60 },
  { key: "ended", name: "Ended", about: "Its trial ended three days ago. The reports are locked, and events are still taken in.", age: 17 },
  { key: "stopped", name: "Stopped", about: "Its plan ended about three weeks ago. The reports are locked, and nothing is taken in.", age: 90 },
  { key: "new", name: "New", about: "The second workspace of somebody who had their trial before, so it waits for a plan.", age: 0, sites: 0 },
  { key: "suspended", name: "Suspended", about: "Suspended by the operator, whose note nobody else may ever see.", age: 30 },
  { key: "open", name: "Open", about: "From before there were plans, so without a limit and without an end.", age: 400 },
  { key: "no-site", name: "No site", about: "In its trial, and nobody has added a site yet.", age: 0, sites: 0 },
  { key: "closed", name: "Closed", about: "Deleted by its admin yesterday. For them it does not exist, and the operator can still bring it back.", age: 30 },
];
const DAY = 86_400_000, daysAgo = (days: number) => new Date(Date.now() - days * DAY);

if (!keep) await fill();
async function fill() {
  const { demo } = await import("../scripts/demo.ts"), { newMember } = await import("../lib/accounts/people.ts"), { invite } = await import("../lib/accounts/invitations.ts"), { makeWorkspace } = await import("../lib/workspace/workspaces.ts");
  const { closeWorkspace } = await import("../lib/workspace/close.ts"), { cancelPlan, refreshSubscription, startCheckout } = await import("../lib/billing/billing.ts"), { setUpBilling } = await import("../lib/billing/setup.ts"), { countUsage, sizeOf, written } = await import("../lib/usage/meter.ts");
  // The made-up product belongs to an install of one's own, which is what this one is for a moment.
  delete process.env.HOSTED;
  const { id: from } = await demo(), [{ workspace_id: home }] = await sql("select workspace_id from frondsight.sites where id = $1", [from]);
  process.env.HOSTED = "on";

  const password = await hashPassword(PASSWORD), ids: Record<string, string> = {}, change = (key: string, set: string, values: unknown[] = []) => sql(`update frondsight.workspaces set ${set} where id = $1`, [ids[key], ...values]);
  const person = async (email: string, workspace: string, role: "admin" | "viewer", since: Date) => {
    const { id } = (await sql("select id from frondsight.members where email = $1", [email]))[0] ?? await tx(db => newMember(db, email, password));
    await sql("insert into frondsight.workspace_members (workspace_id, member_id, role, created_at) values ($1, $2, $3, $4) on conflict do nothing", [workspace, id, role, since]);
    return id as string;
  };
  for (const { key, name, age } of PLACES) {
    const email = `admin@${key}.example.com`, admin = (await tx(db => newMember(db, email, password))).id, since = daysAgo(age);
    const id = (ids[key] = await tx(db => makeWorkspace(db, { memberId: admin, email, party: { company: name, country: "Sweden", address: "Example Street 2, 111 22 Stockholm", number: "556000-0001", acceptedBy: email } })));
    await change(key, "created_at = $2::timestamptz, trial_ends_at = $2::timestamptz + interval '14 days'", [since]);
    await sql("update frondsight.workspace_members set created_at = $2 where workspace_id = $1", [id, since]); await sql("update frondsight.agreements set accepted_at = $2 where workspace_id = $1", [id, since]);
    await person(`viewer@${key}.example.com`, id, "viewer", since);
  }
  await person("both@example.com", ids["two-sites"], "admin", daysAgo(20)); await person("both@example.com", ids.active, "viewer", daysAgo(10));
  for (const [i, someone] of ["anna", "berit", "carl"].entries()) await person(`${someone}@example.com`, ids.active, i ? "viewer" : "admin", daysAgo(9 - i));

  // Each site gets a copy of what the made-up product has, with ids of its own. A new table comes along by itself, as long as it names its site.
  const columns = await sql<{ table: string; into: string; values: string }>(`select c.table_name as table, string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) as into,
      string_agg(case when c.column_name = 'site_id' then '$1' when c.udt_name = 'uuid' then format('md5(%I::text || $1)::uuid', c.column_name) else quote_ident(c.column_name) end, ', ' order by c.ordinal_position) as values
    from information_schema.columns c join pg_class t on t.relname = c.table_name and t.relnamespace = 'frondsight'::regnamespace where c.table_schema = 'frondsight' and c.is_identity = 'NO' and coalesce(c.column_default, '') not like 'nextval%'
      and exists (select 1 from information_schema.columns s where s.table_schema = 'frondsight' and s.table_name = c.table_name and s.column_name = 'site_id') group by 1`), filled: typeof columns = [];
  for (const table of columns) if ((await sql(`select 1 from frondsight.${table.table} where site_id = $1 limit 1`, [from])).length) filled.push(table);
  const site = (id: string, workspace: string, name: string, since: Date) => tx(async db => {
    await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_label_prop, setup_hidden, retention_months, created_at) select $1, $2, $3, hostnames, timezone, currency, account_label_prop, setup_hidden, 24, $4 from frondsight.sites where id = $5", [id, workspace, name, since, from]);
    // So the order of the tables does not matter.
    await db.query("set local session_replication_role = replica");
    for (const { table, into, values } of filled) await db.query(`insert into frondsight.${table} (${into}) select ${values} from frondsight.${table} where site_id = $2`, [id, from]);
  }, { slow: true });
  const wanted = PLACES.flatMap(({ key, name, age, sites = 1 }) => Array.from({ length: sites }, (_, i) => () => site(i ? `${key}-site-${i + 1}` : `${key}-site`, ids[key], i ? `${name}, the second` : name, daysAgo(age))));
  await Promise.all([1, 2, 3].map(async () => { for (let next; (next = wanted.shift());) await next(); }));
  await sql("delete from frondsight.workspaces where id = $1", [home]);
  await sql(`insert into frondsight.usage (workspace_id, day, events, browser, bytes, browser_bytes) select s.workspace_id, (e.ts at time zone 'UTC')::date, count(*), count(*) filter (where e.source = 'browser'), sum(${sizeOf("events", "e")}), coalesce(sum(${sizeOf("events", "e")}) filter (where e.source = 'browser'), 0)
    from frondsight.events e join frondsight.sites s on s.id = e.site_id group by 1, 2`);

  // What was bought, in the order of its age, because time passes for everybody at once.
  process.env.PUBLIC_URL = "https://stats.example.com"; await setUpBilling(() => {}); process.env.PUBLIC_URL = APP;
  const buy = async (key: string, plan: "starter" | "growth" | "scale", interval: "month" | "year" = "month") => billing.pay(await startCheckout(ids[key], plan, interval, `admin@${key}.example.com`));
  await buy("stopped", "starter"); await refreshSubscription(ids.stopped); await cancelPlan(ids.stopped); billing.pass(17);
  billing.card((await buy("past-due", "growth")).customer, "declined"); billing.pass(21);
  for (const key of ["active", "cancelled"]) await buy(key, "growth"); for (const key of ["over", "full"]) await buy(key, "starter"); await buy("two-sites", "scale", "year"); billing.pass(12);
  for (const key of ["stopped", "past-due", "active", "cancelled", "over", "full", "two-sites"]) await refreshSubscription(ids[key]);
  await cancelPlan(ids.cancelled); await sql("update frondsight.billing set past_due_since = $2 where workspace_id = $1", [ids["past-due"], daysAgo(3)]);

  await change("stopped", "ended_at = $2", [daysAgo(20)]); await change("ended", "ended_at = $2", [daysAgo(3)]); await change("new", "trial_ends_at = created_at, ended_at = created_at"); await change("open", "trial_ends_at = null");
  await change("gift", "gift_plan = 'growth', gift_until = $2", [daysAgo(-5)]); await change("suspended", "suspended_at = $2, suspended_for = 'A note of the operator that no page and no mail may show'", [daysAgo(1)]);
  const now = new Date(), lately = [0, 1, 2].map(daysAgo).filter(day => day.getUTCMonth() === now.getUTCMonth());
  countUsage(ids.over, now, { events: 180_000, browser: 170_000, bytes: 45e6, browserBytes: 42e6 }); countUsage(ids.full, now, { events: 300_000, browser: 290_000, bytes: 75e6, browserBytes: 72e6 });
  for (const day of lately) { countUsage(ids.full, day, { refused: 4_321, slowed: 210 }); countUsage(ids.stopped, day, { refused: 1_234 }); }
  await written(true);
  await invite((await sql("select id from frondsight.members where email = 'admin@active.example.com'"))[0].id, ids.active, { email: "invited@example.com", role: "viewer" });
  await closeWorkspace(ids.closed, "admin@closed.example.com"); await change("closed", "closed_at = closed_at - interval '1 day', delete_after = delete_after - interval '1 day'");
}

/** How everything stands at this moment. */
async function look() {
  const rows = await sql<WorkspaceRow>(WORKSPACE), sites = await sql("select id, workspace_id from frondsight.sites order by created_at, id"), people = await sql("select p.workspace_id, p.role, m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id order by p.created_at, m.email");
  const described = rows.map(row => ({ row, at: PLACES.findIndex(place => place.name === row.name) })).sort((a, b) => (a.at + 100) % 100 - (b.at + 100) % 100 || +a.row.created_at - +b.row.created_at);
  return described.map(({ row, at }) => {
    const { state, plan } = standingOf(row, row, true), who = (role: string) => people.filter(person => person.workspace_id === row.id && person.role === role).map(person => person.email as string);
    return { name: row.name, about: PLACES[at]?.about ?? "Made since then.", state, plan, id: row.id, address: `${APP}/workspace/${row.id}`, sites: sites.filter(site => site.workspace_id === row.id).map(site => `${APP}/${site.id}`), admins: who("admin"), viewers: who("viewer") };
  });
}
/** Whoever has this cookie is signed in. A cookie counts for every port of a host, so the page on the next port can give it. It has to look as `startSession` in lib/auth/session.ts makes it. */
async function sessionOf(email: string): Promise<string | undefined> {
  const [member] = await sql("select id, session_epoch from frondsight.members where email = $1", [email]);
  if (!member) return undefined;
  const body = Buffer.from(JSON.stringify({ m: member.id, e: member.session_epoch, x: Date.now() + 30 * DAY })).toString("base64url");
  return `frondsight_session=${body}.${hmac(body, "session")}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
}

const safe = (text: string) => text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`), link = (to: string, text = to) => `<a href="${safe(to)}">${safe(text)}</a>`;
const page = (title: string, body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
  :root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif } body { max-width: 1100px; margin: 24px auto; padding: 0 16px } h1 { font-size: 22px; font-weight: 500 } h2 { font-size: 16px; font-weight: 500; margin: 0 }
  table { border-collapse: collapse; width: 100% } td, th { text-align: left; vertical-align: top; padding: 8px 12px 8px 0; border-top: 1px solid #8884; font-weight: 400 } nav a { margin-right: 16px } article { border: 1px solid #8884; border-radius: 10px; padding: 14px 16px; margin: 16px 0 } pre { white-space: pre-wrap; font: inherit } iframe { width: 100%; height: 420px; border: 0; background: #fff } small { opacity: .7 }</style>
  <nav>${link("/", "Workspaces")}${link("/mails", "Mails")}${link(APP, "The app")}</nav><h1>${title}</h1>${body}</html>`;
const signIn = (email: string, to: string) => link(`/as/${encodeURIComponent(email)}?to=${encodeURIComponent(to)}`, email);
/** The text of a mail, with links that work. */
const linked = (text: string) => safe(text).replace(/https?:\/\/[^\s<>]+?(?=[.,)]*(?:\s|$))/g, address => `<a href="${address}">${address}</a>`);
const letters = (to: string | null) => mailbox.letters.toReversed().filter(letter => !to || letter.to.includes(to)).map(({ from, to, headers, text, html }: Letter) => ({ from, to, subject: headers.subject, date: headers.date, links: [...new Set(text.match(/https?:\/\/[^\s<>]+?(?=[.,)]*(?:\s|$))/g) ?? [])], text, html, headers }));

async function answer(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url!, HERE), say = (type: string, body: string) => void response.writeHead(200, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body), json = (value: unknown) => say("application/json", JSON.stringify(value, null, 2));
  if (url.pathname === "/list.json") return json({ app: APP, password: PASSWORD, workspaces: await look() });
  if (url.pathname === "/mails.json") return json(letters(url.searchParams.get("to")));
  if (url.pathname.startsWith("/as/")) {
    const email = decodeURIComponent(url.pathname.slice(4)), cookie = await sessionOf(email), to = url.searchParams.get("to") ?? APP;
    return void (cookie ? response.writeHead(303, { "set-cookie": cookie, location: to.startsWith("/") ? APP + to : to }).end() : response.writeHead(404).end(`Nobody signs in as ${email}.`));
  }
  if (url.pathname === "/mails") {
    const all = letters(url.searchParams.get("to"));
    return say("text/html", page("Every mail that was sent, the newest first", `${all.map(letter => `<article><h2>${safe(letter.subject)}</h2><small>to ${letter.to.map(to => link(`/mails?to=${encodeURIComponent(to)}`, to)).join(", ")} from ${safe(letter.headers.from)}, ${safe(letter.date ?? "")}</small>
      <pre>${linked(letter.text)}</pre>${letter.html ? `<details><summary>As a mail program shows it</summary><iframe sandbox="allow-popups allow-top-navigation-by-user-activation" srcdoc="${safe(`<base target="_top">${letter.html}`)}"></iframe></details>` : ""}</article>`).join("") || "<p>None yet.</p>"}
      <script>setInterval(async () => { const now = await fetch("/mails.json" + location.search).then(answer => answer.json(), () => []); if (now.length > ${all.length}) location.reload(); }, 2000)</script>`));
  }
  if (url.pathname !== "/") return void response.writeHead(404).end("There is nothing here.");
  say("text/html", page("Workspaces", `<p>The password of everybody is <b>${PASSWORD}</b>. A click on an address signs you in as that person.</p><table><tr><th>Workspace<th>Stands as<th>Admins<th>Viewers<th>Sites</tr>${(await look()).map(({ name, about, state, plan, address, sites, admins, viewers }) =>
    `<tr><td>${link(address, name)}<br><small>${safe(about)}</small><td>${state}${plan ? `, ${plan}` : ""}<td>${admins.map(email => signIn(email, address)).join("<br>")}<td>${viewers.map(email => signIn(email, address)).join("<br>")}<td>${sites.map(site => link(site, site.slice(APP.length))).join("<br>")}</tr>`).join("")}</table>`));
}
const desk = createServer((request, response) => { answer(request, response).catch(error => { console.error(error); response.writeHead(500).end(String(error)); }); });
await new Promise<void>(resolve => desk.on("error", () => fail(`Something listens on port ${PORT + 1} already. Choose another port.`)).listen(PORT + 1, "127.0.0.1", resolve));

/* The app itself. */
if (dev) await new Promise(resolve => spawn(process.execPath, ["scripts/build-tracker.mjs"], { cwd: ROOT, stdio: "ignore" }).on("exit", resolve));
const app = spawn(process.execPath, dev ? ["node_modules/next/dist/bin/next", "dev", "-p", String(PORT), "-H", "127.0.0.1"] : [".next/standalone/server.js"], { cwd: ROOT, stdio: "inherit", env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: dev ? "development" : "production", NEXT_TELEMETRY_DISABLED: "1", ...SETTINGS } as NodeJS.ProcessEnv });
billing.to = `${APP}/api/billing/webhook`;
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  app.kill(); desk.closeAllConnections(); desk.close();
  await Promise.allSettled([mailbox.close(), billing.stop(), pool().end(), app.exitCode === null && app.signalCode === null && new Promise(resolve => app.on("exit", resolve))]);
  process.exit(code);
}
app.on("exit", code => { if (!stopping) { console.error("The app has stopped."); void stop(code || 1); } });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void stop());

for (;;) { if (await fetch(`http://127.0.0.1:${PORT}/api/health`).then(answer => answer.ok, () => false)) break; await new Promise(resolve => setTimeout(resolve, 300)); }
const places = await look(), wide = Math.max(...places.map(place => place.name.length)), sure = Math.max(...places.map(place => place.state.length + (place.plan?.length ?? -2) + 2));
console.log(`\n${places.map(({ name, state, plan, address }) => `${name.padEnd(wide)}  ${(plan ? `${state}, ${plan}` : state).padEnd(sure)}  ${address}`).join("\n")}\n
The app                 ${APP}
Sign in as anybody      ${HERE}
Every mail that is sent ${HERE}/mails
For a script            ${HERE}/list.json and ${HERE}/mails.json?to=somebody@example.com

admin@trial.example.com and viewer@trial.example.com are the people of the first one, and so on. The password of everybody is ${PASSWORD}.
Ctrl+C stops all of it.`);
