/**
 * A service with customers in it, to click through on your own machine: a workspace in every state, people to sign in as, every
 * mail that goes out, a made-up Stripe where plans are paid, a made-up Google to sign in with, and what a customer connects:
 * a database and a Stripe account.
 * Nothing in it is real, and nothing leaves this machine.
 *
 *   npm run build && node tests/play.ts 4200    the app on port 4200. The page on port 4201 has everything else on it
 *   node tests/play.ts 4200 --dev               with `next dev` in place of the build, so a change shows at once
 *   node tests/play.ts 4200 --keep              goes on with what is there from the last time
 *
 * It takes four ports in a row, and a Postgres in which it may make databases and users. Each port has databases of its own
 * there, made anew every time. PLAY_DATABASE_URL names another one, with "play" or "test" in its name, because everything in
 * it is deleted. Ctrl+C stops all of it. `tests/play-data.ts` says who and what is in it.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text as readAll } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { MadeUpCaddy } from "./caddy.ts";
import { FakeBilling } from "./fake-billing.ts";
import type { FakeStripe } from "./fake-stripe.ts";
import { GoogleDoor } from "./google-door.ts";
import { openMailbox, type Letter } from "./mailbox.ts";
import { NameServer } from "./name-server.ts";
import { front, leave } from "./strangers.ts";

const [flags, words] = [process.argv.slice(2).filter(word => word.startsWith("-")), process.argv.slice(2).filter(word => !word.startsWith("-"))];
const PORT = Number(words[0] ?? 4200), ROOT = fileURLToPath(new URL("..", import.meta.url)), dev = flags.includes("--dev"), keep = flags.includes("--keep");
const fail = (text: string): never => { console.error(text); process.exit(1); };
if (words.length > 1 || flags.some(flag => !["--dev", "--keep"].includes(flag)) || !Number.isInteger(PORT) || PORT < 1024 || PORT > 65_000) fail("Usage: node tests/play.ts [port] [--dev] [--keep]");
if (!dev && !existsSync(`${ROOT}.next/standalone/server.js`)) fail("There is no build yet. Run: npm run build. Or use --dev, which needs none.");
const free = (port: number) => new Promise<boolean>(resolve => { const server = createServer().once("error", () => resolve(false)).listen(port, "127.0.0.1", () => server.close(() => resolve(true))); });
for (const port of [PORT, PORT + 1, PORT + 2, PORT + 3]) if (!(await free(port))) fail(`Something listens on port ${port} already. Four ports in a row are needed, from the one you name.`);

const DATABASE = new URL(process.env.PLAY_DATABASE_URL || `postgres://postgres:postgres@127.0.0.1:5432/frondsight_play_${PORT}`), name = DATABASE.pathname.slice(1);
if (!/^[a-z0-9_]*(play|test)[a-z0-9_]*$/.test(name) || name.length > 50) fail("The name of the database has to contain \"play\" or \"test\", and may only have small letters, digits and underscores, because everything in it is deleted.");
process.env.TEST_DATABASE_URL = DATABASE.href;

const APP = `http://localhost:${PORT}`, HERE = `http://localhost:${PORT + 1}`;
const mailbox = await openMailbox(), billing = new FakeBilling(), way = await front(), google = new GoogleDoor();
const CLIENT = { GOOGLE_CLIENT_ID: "1-play.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "made-up" };
google.clients.set(CLIENT.GOOGLE_CLIENT_ID, { secret: CLIENT.GOOGLE_CLIENT_SECRET, back: `${APP}/api/google/signin/callback` });
/** What a customer finds who wants a name of their own. The record for one with "stats" comes while they wait, as if they had just made it. */
const TARGET = "names.example.net", names = await NameServer.open({ [TARGET]: { a: ["203.0.113.11"], caa: [["issue", "letsencrypt.org"]] }, "acme.com": { ns: ["ada.ns.cloudflare.com"] }, "example.com": { ns: ["ns1.example.net"] }, "visits.acme.com": { cname: TARGET }, "shop.acme.com": { cname: "shops.example.org" }, "shops.example.org": { a: ["198.51.100.7"] }, "cloud.acme.com": { a: ["104.16.1.1"] } });
const making = setInterval(() => { for (const name of new Set(names.asked.splice(0).flatMap(asked => /^cname (stats\..+)$/.exec(asked)?.[1] ?? []))) setTimeout(() => names.set(name, { cname: TARGET }), 15_000).unref(); }, 1000);
const caddy = await MadeUpCaddy.open(name => fetch(`http://127.0.0.1:${PORT}/internal/ask?domain=${name}`).then(answer => answer.ok, () => false));
/** Every setting of a service. The app gets these and none of yours. */
const SETTINGS: Record<string, string> = {
  HOSTED: "on", DEMO: "on", PUBLIC_URL: APP, OWN_DOMAIN_TARGET: TARGET, PORT: String(PORT), HOSTNAME: "127.0.0.1", DATABASE_URL: DATABASE.href, APP_SECRET: "made-up-and-the-same-every-time-on-every-machine",
  SMTP_URL: mailbox.url, MAIL_FROM: "FrondSight <stats@example.com>", SUPPORT_EMAIL: "support@example.com",
  OPERATOR_NAME: "Acme AB", OPERATOR_ADDRESS: "Example Street 1, 111 22 Stockholm, Sweden", OPERATOR_NUMBER: "556000-0000, Swedish Companies Registration Office", OPERATOR_VAT: "SE556000000001", OPERATOR_LAW: "Sweden",
  DATA_REGION: "Germany", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers and backups; Example Mail Inc. | United States | Sending email | EU-US Data Privacy Framework", BACKUP_DAYS: "35", OUTGOING_IP: "203.0.113.10",
  BILLING_STRIPE_KEY: billing.key, BILLING_STRIPE_WEBHOOK_SECRET: billing.secret, BILLING_STRIPE_ADDRESS: await billing.start(PORT + 2), STRIPE_API_URL: `http://127.0.0.1:${PORT + 3}`, ...CLIENT,
};
// The parts of the product that are used in here read them too.
Object.assign(process.env, SETTINGS);

/**
 * How this service is let into the database of a customer. The product refuses every address that is not on the internet
 * (lib/sync/guard.ts), and the one here stands on this machine. So the app and this process run a piece of code before
 * anything else: one made-up host has an address that counts as public, and it leads to the encrypted front of that database.
 * No other host exists, and nothing is fetched from the internet. This cannot happen in the product: no setting switches it on,
 * and it is only here, handed to the app with `--import` by the command that starts it. The image has no `tests/` folder either.
 */
const DOOR = `data:text/javascript,${encodeURIComponent(`import { connect } from "node:net";
const nobody = async () => { throw Object.assign(new Error("There is no internet in here."), { fault: true, code: "unknown" }); }, really = globalThis.fetch, near = /^(localhost|127\\.0\\.0\\.1)$/;
globalThis.__frondsightNetwork = { find: async host => (host === "db.example.com" ? ["8.8.8.8"] : nobody()), open: ip => connect({ host: "127.0.0.1", port: ip === "8.8.8.8" ? ${way} : 1 }) };
// The addresses that messages go to. Whatever is sent there stands on the page next to the app, and one that ends in /500 or /410 answers so.
const chats = /^(hooks\\.slack\\.com|discord\\.com|[a-z0-9.-]+\\.webhook\\.office\\.com|hooks\\.example\\.com)$/, google = /^(accounts\\.google\\.com|oauth2\\.googleapis\\.com|www\\.googleapis\\.com)$/;
globalThis.__frondsightOutside = { find: nobody, instead: url => (chats.test(url.hostname) ? "http://127.0.0.1:${PORT + 1}/slack" : google.test(url.hostname) ? "${HERE}/google" : undefined) };
globalThis.__frondsightNames = ${JSON.stringify({ dns: names.address, caddy: { host: "127.0.0.1", port: caddy.port }, ca: caddy.authority.cert })};
globalThis.fetch = async (to, how) => { const { hostname } = new URL(to.url ?? to); return near.test(hostname) ? really(to, how) : hostname === "hooks.slack.com" ? really("http://127.0.0.1:${PORT + 1}/slack", { method: "POST", body: how.body }) : nobody(); };`)}`;
await import(DOOR);

const server = new pg.Client({ connectionString: Object.assign(new URL(DATABASE), { pathname: "/postgres" }).href });
await server.connect().catch(error => fail(`There is no Postgres at ${DATABASE.host}: ${error.message}. PLAY_DATABASE_URL says where to look.`));
const there = (await server.query("select 1 from pg_database where datname = $1", [name])).rowCount;
if (keep && !there) fail(`There is nothing to go on with yet: no database called ${name}. Leave out --keep.`);
const { asCustomer, CONNECT, fill, look, PASSWORD, sessionOf, shopStripe, USERS } = await import("./play-data.ts"), { pool, ready, sql } = await import("../lib/core/db.ts"), { makeIndexes } = await import("../lib/core/indexes.ts");
if (!keep) {
  for (const each of [`${name}_shop`, name]) await server.query(`drop database if exists ${each} with (force)`);
  for (const user of USERS) await server.query(`drop role if exists ${user}`);
  for (const each of [name, `${name}_shop`]) await server.query(`create database ${each}`);
}
await server.end();
let stripe: FakeStripe | undefined;
const open = async () => { stripe = await shopStripe(); await stripe.start(PORT + 3); return stripe; };
await ready(); await makeIndexes();
const said: { at: Date; text: string }[] = [];
/** What stands in no table of the app goes into one of its own, for `--keep`: what the made-up Stripe knows, the mails, and what Slack was told. */
let last = "";
const remember = async () => { const now = JSON.stringify([billing.memory, mailbox.letters, said]); if (now !== last) await sql("insert into play.memory (id, value) values (1, $1) on conflict (id) do update set value = excluded.value", [(last = now)]); };
if (keep) {
  const [{ value }] = await sql("select value from play.memory"), [known, letters, told] = JSON.parse(value);
  billing.memory = known; mailbox.letters.push(...letters); said.push(...told); await open();
} else {
  await sql("create schema play"); await sql("create table play.memory (id int primary key, value text not null)");
  await fill(billing, open); await remember();
  await sql("insert into frondsight.site_names (site_id, name, state, good_until, checked_at, certificate_until, try_at, created_at, seen_at) values ('active-site', 'visits.acme.com', 'good', now() + interval '14 days', now(), now() + interval '60 days', now() + interval '20 hours', now() - interval '30 days', now() - interval '3 hours')");
}
const saving = setInterval(() => void remember().catch(console.error), 3000);

/* The page next to the app. */

const safe = (text: string) => text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`), link = (to: string, text = to) => `<a href="${safe(to)}">${safe(text)}</a>`;
const page = (title: string, body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
  :root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif } body { max-width: 1100px; margin: 24px auto; padding: 0 16px } h1, h2 { font-size: 22px; font-weight: 500 } h2 { font-size: 16px; margin: 0 } h1 + h2, table + h2 { margin-top: 32px }
  table { border-collapse: collapse; width: 100% } td, th { text-align: left; vertical-align: top; padding: 8px 12px 8px 0; border-top: 1px solid #8884; font-weight: 400 } nav a { margin-right: 16px } article { border: 1px solid #8884; border-radius: 10px; padding: 14px 16px; margin: 16px 0 }
  pre { white-space: pre-wrap; font: inherit } iframe { width: 100%; height: 420px; border: 0; background: #fff } small { opacity: .7 } code { word-break: break-all } textarea { width: 100%; height: 120px; box-sizing: border-box }</style>
  <nav>${link("/", "Workspaces")}${link("/mails", "Mails")}${link(APP, "The app")}</nav><h1>${title}</h1>${body}</html>`;
const signIn = (email: string, to: string) => link(`/as/${encodeURIComponent(email)}?to=${encodeURIComponent(to)}`, email);
/** The text of a mail, with links that work. */
const LINK = /https?:\/\/[^\s<>]+?(?=[.,)]*(?:\s|$))/g, linked = (text: string) => safe(text).replace(LINK, address => `<a href="${address}">${address}</a>`);
const letters = (to: string | null) => mailbox.letters.toReversed().filter(letter => !to || letter.to.includes(to)).map(({ from, to, headers, text, html }: Letter) => ({ from, to, subject: headers.subject, date: headers.date, links: [...new Set(text.match(LINK) ?? [])], text, html, headers }));

async function answer(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url!, HERE), say = (type: string, body: string, status = 200) => void response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body), json = (value: unknown) => say("application/json", JSON.stringify(value, null, 2));
  if (url.pathname === "/list.json") return json({ app: APP, password: PASSWORD, connect: CONNECT, workspaces: await look() });
  if (url.pathname === "/mails.json") return json(letters(url.searchParams.get("to")));
  if (url.pathname === "/slack.json") return json(said.toReversed());
  if (url.pathname.startsWith("/google/")) return google.answer(request, response, url);
  if (/^\/slack(\/|$)/.test(url.pathname) && request.method === "POST") {
    const text = await readAll(request), status = Number(/\/([45]\d\d)$/.exec(url.pathname)?.[1] ?? 200);
    if (status === 200) said.push({ at: new Date(), text });
    return say("text/plain", status === 200 ? "ok" : "no", status);
  }
  if (url.pathname === "/sql" && request.method === "POST") {
    const body = await readAll(request), wrong = await asCustomer(request.headers["content-type"]?.includes("form") ? new URLSearchParams(body).get("sql") ?? "" : body).then(() => "", error => String(error.message));
    return say("text/plain", wrong || "Done. If it made a user, its password is the one that everybody has.", wrong ? 400 : 200);
  }
  if (url.pathname.startsWith("/as/")) {
    // A cookie counts for every port of a host, so this page can give one to the app.
    const email = decodeURIComponent(url.pathname.slice(4)), cookie = await sessionOf(email), to = url.searchParams.get("to") ?? APP;
    return void (cookie ? response.writeHead(303, { "set-cookie": cookie, location: to.startsWith("/") ? APP + to : to }).end() : say("text/plain", `Nobody signs in as ${email}.`, 404));
  }
  if (url.pathname === "/mails") {
    const all = letters(url.searchParams.get("to"));
    return say("text/html", page("Every mail that was sent, the newest first", `${said.length ? `<p>Slack was told ${said.length === 1 ? "something" : `${said.length} things`}: ${link("/slack.json")}</p>` : ""}${all.map(letter => `<article><h2>${safe(letter.subject)}</h2><small>to ${letter.to.map(to => link(`/mails?to=${encodeURIComponent(to)}`, to)).join(", ")} from ${safe(letter.headers.from)}, ${safe(letter.date ?? "")}</small>
      <pre>${linked(letter.text)}</pre>${letter.html ? `<details><summary>As a mail program shows it</summary><iframe sandbox="allow-popups allow-top-navigation-by-user-activation" srcdoc="${safe(`<base target="_top">${letter.html}`)}"></iframe></details>` : ""}</article>`).join("") || "<p>None yet.</p>"}
      <script>setInterval(async () => { const now = await fetch("/mails.json" + location.search).then(answer => answer.json(), () => []); if (now.length > ${all.length}) location.reload(); }, 2000)</script>`));
  }
  if (url.pathname !== "/") return say("text/plain", "There is nothing here.", 404);
  say("text/html", page("Workspaces", `<p>The password of everybody is <b>${PASSWORD}</b>. A click on an address signs you in as that person. What a workspace pays goes to a made-up Stripe, where you can also let a card fail or a month pass.</p><table><tr><th>Workspace<th>Stands as<th>Admins<th>Viewers<th>Sites</tr>${(await look()).map(({ name, about, state, plan, address, payments, sites, admins, viewers }) =>
    `<tr><td>${link(address, name)}<br><small>${safe(about)}</small><td>${state}${plan ? `, ${plan}` : ""}${payments ? `<br>${link(payments, "Its payments")}` : ""}<td>${admins.map(email => signIn(email, address)).join("<br>")}<td>${viewers.map(email => signIn(email, address)).join("<br>")}<td>${sites.map(site => link(site, site.slice(APP.length))).join("<br>")}</tr>`).join("")}</table>
    <h2>What a customer can connect</h2><p>A database, with a user who can only read:<br><code>${safe(CONNECT.reader)}</code></p><p>The same one with a user who could change data. The app does not keep that one, and gives you SQL that makes another user:<br><code>${safe(CONNECT.owner)}</code></p>
    <form method="post" action="/sql"><p>Run that SQL in the database of the customer:<br><textarea name="sql"></textarea><br><button>Run</button></p></form><p>A Stripe account, by its key:<br><code>${CONNECT.stripe}</code></p><p>A name of their own, under Custom domain in the settings: for one that begins with <code>stats.</code>, the record comes a quarter of a minute after you have added it. <code>shop.acme.com</code> leads elsewhere, <code>cloud.acme.com</code> goes through Cloudflare, <code>visits.acme.com</code> belongs to the workspace Active, and no other has a record.</p>`));
}
const desk = createServer((request, response) => { answer(request, response).catch(error => { console.error(error); response.writeHead(500).end(String(error)); }); });
await new Promise<void>(resolve => desk.listen(PORT + 1, "127.0.0.1", resolve));

/* The app itself. */

if (dev) await new Promise(resolve => spawn(process.execPath, ["scripts/build-tracker.mjs"], { cwd: ROOT, stdio: "ignore" }).on("exit", resolve));
const app = spawn(process.execPath, ["--import", DOOR, ...(dev ? ["node_modules/next/dist/bin/next", "dev", "-p", String(PORT), "-H", "127.0.0.1"] : [".next/standalone/server.js"])], { cwd: ROOT, stdio: "inherit", env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: dev ? "development" : "production", NEXT_TELEMETRY_DISABLED: "1", ...SETTINGS } as NodeJS.ProcessEnv });
billing.to = `${APP}/api/billing/webhook`;
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearInterval(saving); clearInterval(making); app.kill(); desk.closeAllConnections(); desk.close();
  await (app.exitCode === null && app.signalCode === null && new Promise(resolve => app.on("exit", resolve)));
  await remember().catch(console.error);
  await Promise.allSettled([mailbox.close(), names.close(), caddy.close(), billing.stop(), stripe?.stop(), leave(), pool().end()]);
  process.exit(code);
}
app.on("exit", code => { if (!stopping) { console.error("The app has stopped."); void stop(code || 1); } });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void stop());

for (;;) { if (await fetch(`http://127.0.0.1:${PORT}/api/health`).then(answer => answer.ok, () => false)) break; await new Promise(resolve => setTimeout(resolve, 300)); }
const places = await look(), wide = Math.max(...places.map(place => place.name.length)), sure = Math.max(...places.map(place => place.state.length + (place.plan?.length ?? -2) + 2));
console.log(`\n${places.map(({ name, state, plan, address }) => `${name.padEnd(wide)}  ${(plan ? `${state}, ${plan}` : state).padEnd(sure)}  ${address}`).join("\n")}\n
The app                         ${APP}
Sign in as anybody, and connect ${HERE}
Every mail that is sent         ${HERE}/mails
For a script                    ${HERE}/list.json and ${HERE}/mails.json?to=somebody@example.com

admin@trial.example.com and viewer@trial.example.com are the people of the first one, and so on. The password of everybody is ${PASSWORD}.
Ctrl+C stops all of it.`);
