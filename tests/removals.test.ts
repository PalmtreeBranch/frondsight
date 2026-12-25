import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { operate } from "../scripts/operator.ts";
import { HOLDS, moment, PARTS } from "../scripts/removals.ts";
import { siteForKey } from "../lib/auth/keys.ts";
import { setPassword } from "../lib/auth/password.ts";
import { sha256 } from "../lib/core/secret.ts";
import { endSubscription } from "../lib/billing/billing.ts";
import { eraseAccount, eraseUser, eraseVisitor } from "../lib/ingest/erase.ts";
import { removeLead } from "../lib/ingest/leads.ts";
import { disconnectProvider } from "../lib/payments/connect.ts";
import { disconnectStripe } from "../lib/stripe/connect.ts";
import { removeSource } from "../lib/sync/change.ts";
import { closeSite, closeWorkspace, removeClosed } from "../lib/workspace/close.ts";
import { tellGone, writeToAdmins } from "../lib/workspace/notices.ts";

vi.mock("../lib/billing/billing.ts", async original => ({ ...(await original<object>()), endSubscription: vi.fn(async () => {}) }));
vi.mock("../lib/workspace/notices.ts", async original => ({ ...(await original<object>()), writeToAdmins: vi.fn(async () => true), tellGone: vi.fn(async () => "sent") }));

let off = () => {};
beforeEach(async () => { off = hostedOn(); await reset(); });
afterEach(() => { off(); vi.clearAllMocks(); });
afterAll(stop);

/** The same ids every time, so the same moment can be made twice: once to live on, and once as the one that was restored. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ACME, BETA, GAMMA, DELTA] = [id(1), id(2), id(3), id(4)], [JO, KIM, LEE, BOB, CY, DAN, SAM, ANN, BEN] = [11, 12, 13, 14, 15, 16, 17, 18, 19].map(id);
const M = inDays(-3), before = inDays(-10), since = inDays(-2), soon = inDays(1), later = inDays(4);

/** The moment that will be restored. */
async function makeMoment() {
  const member = (key: string, email: string) => insert("members", { id: key, email, password_hash: `hash of ${email}`, created_at: before });
  const place = (workspace_id: string, member_id: string, role = "admin") => insert("workspace_members", { workspace_id, member_id, role, created_at: before });
  for (const [key, name] of [[ACME, "Acme"], [BETA, "Beta"], [GAMMA, "Gamma"]]) await insert("workspaces", { id: key, name, created_at: before, trial_ends_at: later });
  for (const [key, email] of [[JO, "jo@example.com"], [KIM, "kim@example.com"], [LEE, "lee@example.com"], [BOB, "bob@example.com"], [CY, "cy@example.com"], [ANN, "ann@example.com"], [BEN, "ben@example.com"]]) await member(key, email);
  for (const [workspace, person, role] of [[ACME, JO], [ACME, KIM, "viewer"], [ACME, LEE, "viewer"], [ACME, ANN, "viewer"], [ACME, BEN, "viewer"], [BETA, BOB], [GAMMA, CY], [GAMMA, KIM, "viewer"]] as [string, string, string?][]) await place(workspace, person, role);
  for (const [site, workspace_id] of [["shop", ACME], ["shop2", ACME], ["blog", ACME], ["beta", BETA], ["gamma", GAMMA]]) await makeSite(site, { workspace_id, created_at: before });
  await insert("oauth_clients", { id: "claude", name: "Claude", redirect_uris: ["https://example.com/back"], created_at: before });
  for (const [key, member_id, workspace_id, site_id] of [[31, JO, ACME, null], [32, KIM, ACME, "shop"], [33, KIM, GAMMA, null], [34, LEE, ACME, null]] as [number, string, string, string | null][]) await insert("oauth_grants", { id: id(key), client_id: "claude", member_id, workspace_id, site_id, access_hash: `access ${key}`, refresh_hash: `refresh ${key}`, created_at: before });
  for (const [key, site_id] of [[41, "shop"], [42, "shop"], [43, "gamma"]] as [number, string][]) await insert("api_keys", { id: id(key), site_id, name: "Server", kind: "write", prefix: "fs", hash: `key ${key}`, created_by: JO, created_at: before });
  for (const [key, email] of [[51, "sam@example.com"], [52, "eve@example.com"]] as [number, string][]) await insert("invitations", { id: id(key), workspace_id: ACME, email, role: "viewer", token_hash: `invitation ${key}`, invited_by: JO, created_at: before, expires_at: later });
  for (const [key, member_id] of [[61, LEE], [62, CY]] as [number, string][]) await insert("mail_links", { id: id(key), kind: "reset", email: "x@example.com", member_id, token_hash: `link ${key}`, created_at: before, expires_at: soon });
  await insert("billing", { workspace_id: GAMMA, customer_id: "cus_gamma", status: "none", checked_at: before });
  for (const [key, name] of [[71, "Orders"], [72, "People"], [73, "Stock"]] as [number, string][]) await insert("sources", { id: id(key), site_id: "shop", name, url_env: `DATABASE_${key}`, mapping: JSON.stringify({ accounts: [] }), created_at: before });
  await insert("sources", { id: id(74), site_id: "blog", name: "Posts", url_env: "DATABASE_74", mapping: JSON.stringify({ accounts: [] }), created_at: before });
  for (const site_id of ["shop", "gamma", "blog"]) await insert("stripe_connections", { site_id, key_enc: "x", key_end: "1234", heard_at: before, connected_at: before });
  // What leads into a site and out of it, and what somebody has to sign in with or to be reached.
  for (const [key, shows] of [["page-1", ["web"]], ["page-2", ["web", "money"]]] as [string, string[]][]) await insert("shares", { id: key, site_id: "shop", name: "Board", shows, created_by: JO, created_at: before });
  for (const key of [81, 82]) await insert("hooks", { id: id(key), site_id: "shop", name: "Robot", url_enc: `url ${key}`, secret_enc: `secret ${key}`, created_at: before });
  for (const key of [83, 84]) await insert("push_devices", { id: id(key), member_id: LEE, endpoint_hash: `phone ${key}`, address_enc: "x", name: "Phone", created_at: before });
  for (const member_id of [JO, LEE]) await insert("mornings", { member_id, hour: 8, timezone: "Europe/Stockholm", sites: ["shop"], way: "mail", next_at: later });
  for (const subject of ["jo", "jo's old one"]) await insert("member_logins", { provider: "google", subject, member_id: JO, created_at: before });
  for (const key of [85, 86]) await insert("note_sources", { id: id(key), site_id: "shop", kind: "github", secret_enc: `secret ${key}`, created_at: before });
  await insert("subscriptions", { site_id: "shop", id: "po:sub", source: "polar", status: "active", currency: "EUR", monthly: 9, started_at: before }); await insert("subscriptions", { site_id: "shop", id: "pa:sub", source: "paddle", status: "active", currency: "EUR", monthly: 9, started_at: before });
  for (const [key, provider] of [[87, "polar"], [88, "paddle"]] as [number, string][]) await insert("payment_connections", { id: id(key), site_id: "shop", provider, key_enc: `key ${key}`, key_end: "1234", connected_at: before, heard_at: before });
  for (const service of ["google_search", "meta_ads"]) await insert("outside", { site_id: "shop", service, kind: "person", secret_enc: `secret of ${service}`, created_at: before });
  for (const name of ["a.example.com", "b.example.com"]) await insert("site_names", { site_id: "shop", name, state: "good", try_at: later, created_at: before });
  for (const key of [44, 45]) await insert("api_keys", { id: id(key), workspace_id: ACME, name: "Token", kind: "token", prefix: "fs", hash: `key ${key}`, rights: ["read"], created_by: JO, created_at: before });
  await insert("removed", { kind: "site", id: "long-gone", at: before }); await insert("leases", { name: "round:care", holder: "worker", until: M });

  for (const site_id of ["shop", "gamma"]) {
    const row = { site_id, ts: before, received_at: before };
    for (const account of ["org_1", "org_2", "o'rg_ü"]) {
      await insert("accounts", { site_id, id: account, created_at: before }); await insert("stripe_customers", { site_id, customer_id: `cus_${account}`, account_id: account });
      await insert("users", { site_id, id: `${account}/jane`, account_id: account }); await insert("events", { ...row, name: "signup_completed", source: "server", account_id: account, user_id: `${account}/jane` });
      await insert("events", { ...row, name: "$pageview", source: "browser", visitor_id: `v ${account}`, user_id: `${account}/jane` }); await insert("sessions", { id: id(site_id === "shop" ? 100 + account.charCodeAt(4) : 300 + account.charCodeAt(4)), site_id, visitor_id: `v ${account}`, user_id: `${account}/jane`, started_at: before, last_at: before });
      // A page of that visit which does not say who is signed in.
      await insert("events", { ...row, account_id: null, name: "$pageview", source: "browser", visitor_id: `v ${account}`, session_id: id(site_id === "shop" ? 100 + account.charCodeAt(4) : 300 + account.charCodeAt(4)) });
      await insert("subscriptions", { site_id, id: `sub_${account}`, source: "stripe", account_id: account, customer_id: `cus_${account}`, status: "active", currency: "EUR", monthly: 9, started_at: before });
    }
    // A visitor who agreed to an id that stays, and what a server said about an account and about nobody in this visit.
    const seen = { visitor_id: "p0a1b2c3d-one-visitor", session_id: id(site_id === "shop" ? 500 : 600) }; await insert("sessions", { id: seen.session_id, site_id, visitor_id: seen.visitor_id, started_at: before, last_at: before });
    for (const more of [{ name: "$pageview", source: "browser" }, { name: "asked", source: "server" }, { name: "paid", source: "server", account_id: "org_2", revenue: 5, currency: "EUR" }]) await insert("events", { ...row, ...seen, ...more });
    for (const [key, source, extra] of [["b:seen", "browser", {}], ["s:seen", "server", { account_id: "org_2" }]] as [string, string, object][]) { await insert("leads", { site_id, id: key, source, at: before, kind: "Demo", kind_key: key, ...seen, ...extra }); await insert("events", { ...row, ...seen, ...extra, name: "lead", source: "browser", dedupe_key: `l:${key}` }); }
    // A payment of a customer of whom it was not known yet whose it is.
    await insert("events", { ...row, name: "payment", source: "stripe", revenue: 9, currency: "EUR", props: JSON.stringify({ customer: "cus_late" }), dedupe_key: "st:in_1" });
    await insert("events", { ...row, name: "payment", source: "stripe", revenue: 9, currency: "EUR", props: JSON.stringify({ customer: "cus_other" }), dedupe_key: "st:in_2" });
    // Two payments with what was given back of them, and what a person did with one of the two is only known afterwards.
    for (const [key, name, revenue] of [["po:one", "payment", 9], ["po:one-back", "refund", -4], ["po:two", "payment", 9], ["po:two-back", "refund", -4]] as [string, string, number][]) await insert("events", { ...row, name, source: "polar", revenue, currency: "EUR", props: JSON.stringify({ customer: "polar:1", payment: key.replace("-back", "") }), dedupe_key: key });
    // What the customer's own server said about it is not from Stripe, and stays.
    await insert("events", { ...row, name: "invoice_seen", source: "server", props: JSON.stringify({ customer: "cus_late" }), dedupe_key: "s:own" });
    for (const [key, source, extra] of [["s:1", "server", {}], ["s:2", "server", {}], ["s:3", "server", { account_id: "org_1" }], ["b:4", "browser", { user_id: "o'rg_ü/jane" }], ["b:5", "browser", {}]] as [string, string, object][]) { await insert("leads", { site_id, id: key, source, at: before, kind: "Demo", kind_key: "demo", ...extra }); await insert("events", { ...row, name: "lead", source, dedupe_key: `l:${key}`, ...extra }); }
  }
}

/** The background work came round again, so this is the newest moment. */
const goesOn = () => sql("update frondsight.leases set until = now() where name = 'round:care'");
/** What people take away afterwards, through the same functions as the app. */
async function liveOn() {
  await goesOn();
  await insert("stripe_customers", { site_id: "shop", customer_id: "cus_late", account_id: "org_1" }); await sql("update frondsight.events set account_id = 'org_1' where site_id = 'shop' and source = 'stripe' and props->>'customer' = 'cus_late'");
  expect(await eraseAccount("shop", "org_1")).toMatchObject({ found: true }); expect(await eraseUser("shop", "o'rg_ü/jane")).toMatchObject({ found: true }); expect(await removeLead("shop", "s:1")).toBe(true); expect(await removeLead("shop", "b:5")).toBe(true);
  expect(await eraseVisitor("shop", "0a1b2c3d-one-visitor")).toEqual({ found: true, visits: 1, events: 3 });
  // This one began before the moment and counted only after it.
  await sql("update frondsight.erased set erased_at = $1 where kind = 'lead'", [new Date(+since - 3_600_000)]);
  await closeWorkspace(BETA); await sql("update frondsight.workspaces set delete_after = now() where id = $1", [BETA]); await closeSite("shop2"); await sql("update frondsight.sites set delete_after = now() where id = 'shop2'"); await removeClosed(new Date(Date.now() + 1_000));
  await sql("delete from frondsight.members where id = $1", [BOB]); await insert("removed", { kind: "member", id: BOB });
  await removeSource("blog", id(74)); await disconnectStripe("blog"); await closeSite("blog"); await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'Spam' where id = $1", [GAMMA]);
  await sql("delete from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [ACME, KIM]); await sql("update frondsight.workspace_members set role = 'admin' where member_id = $1", [LEE]);
  await setPassword(JO, "a new password of Jo"); await sql("update frondsight.members set email = 'jo@acme.example' where id = $1", [JO]);
  await sql("update frondsight.members set email = 'moving' where id = $1", [ANN]); await sql("update frondsight.members set email = 'ann@example.com' where id = $1", [BEN]); await sql("update frondsight.members set email = 'ben@example.com' where id = $1", [ANN]);
  await sql("delete from frondsight.api_keys where id = $1", [id(41)]); await sql("delete from frondsight.invitations where id = $1", [id(51)]); await sql("delete from frondsight.mail_links where id = $1", [id(61)]);
  await sql("update frondsight.oauth_grants set old_refresh_hash = refresh_hash, access_hash = 'access 34, turned', refresh_hash = 'refresh 34, turned', turn = 1, turned_at = now() where id = $1", [id(34)]);
  await removeSource("shop", id(71)); await removeSource("shop", id(72), true); await sql("update frondsight.sources set enabled = false where id = $1", [id(73)]); await disconnectStripe("shop");
  await sql("insert into frondsight.billing (workspace_id, customer_id, subscription_id, plan, interval, events, status, period_end) values ($1, 'cus_acme', 'sub_acme', 'growth', 'month', 500000, 'active', $2)", [ACME, inDays(28)]);
  await sql("update frondsight.workspaces set gift_plan = 'scale', gift_until = $2 where id = $1", [GAMMA, inDays(30)]); await insert("notices", { workspace_id: ACME, kind: "usage-80", period: "2026-12/500000" });
  await sql("delete from frondsight.shares where id = 'page-1'"); await sql("update frondsight.shares set shows = '{web}', password_hash = 'x' where id = 'page-2'"); await sql("delete from frondsight.hooks where id = $1", [id(81)]); await sql("update frondsight.hooks set secret_enc = 'a new one' where id = $1", [id(82)]);
  await sql("delete from frondsight.push_devices where id = $1", [id(83)]); await sql("delete from frondsight.mornings where member_id = $1", [LEE]); await sql("delete from frondsight.member_logins where subject = 'jo''s old one'"); await sql("delete from frondsight.note_sources where id = $1", [id(85)]); await sql("update frondsight.note_sources set enabled = false where id = $1", [id(86)]);
  await disconnectProvider("shop", "polar"); await insert("erased", { site_id: "shop", kind: "payment", hash: sha256("shop:payment:po:one"), erased_at: inDays(-1) }); await sql("delete from frondsight.events where site_id = 'shop' and dedupe_key like 'po:one%'"); await sql("update frondsight.payment_connections set key_enc = 'a new one', key_end = '9876' where id = $1", [id(88)]); await sql("delete from frondsight.outside where service = 'google_search'"); await sql("update frondsight.outside set secret_enc = 'a new one'");
  await sql("delete from frondsight.site_names where name = 'a.example.com'"); await sql("update frondsight.site_names set gone_at = $1", [inDays(-1)]); await insert("mail_stops", { site_id: "shop", kind: "weekly", address_hash: "who has had enough", at: inDays(-1) });
  await sql("delete from frondsight.api_keys where id = $1", [id(44)]); await sql("update frondsight.api_keys set old_hash = hash, old_until = $2, hash = 'renewed', sites = '{shop}' where id = $1", [id(45), soon]);
  // These two are new, and the restored moment cannot know them.
  await insert("members", { id: SAM, email: "sam@example.com", password_hash: "x" }); await insert("workspace_members", { workspace_id: ACME, member_id: SAM, role: "viewer" });
  await insert("members", { id: DAN, email: "dan@example.com", password_hash: "x" }); await insert("workspaces", { id: DELTA, name: "Delta" }); await insert("workspace_members", { workspace_id: DELTA, member_id: DAN, role: "admin" }); await insert("billing", { workspace_id: DELTA, customer_id: "cus_delta", subscription_id: "sub_delta", status: "active" });
}

const lines = async (...args: string[]) => { const said: string[] = [], notes: string[] = []; await operate(args, line => said.push(line), line => notes.push(line)); return { said, notes }; };
const exported = async () => (await lines("removals", "export", since.toISOString().slice(0, 19))).said.join("");
/** Applies a file through the program itself, which reads it from its way in, as the script on the server does. */
const apply = (file: string, ...flags: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/frondsight.ts", "removals", "apply", "-", ...flags], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", input: file, env: { ...process.env, NODE_OPTIONS: "" }, maxBuffer: 1e9 });
  expect(stderr).toBe(""); expect(status).toBe(0); return stdout.trimEnd().split("\n");
};
const tables = async () => (await sql("select table_name as name from information_schema.tables where table_schema = 'frondsight' and table_type = 'BASE TABLE' and table_name <> 'migrations' order by 1")).map(row => row.name as string);
/** Every row of every table as text, without what says nothing about what was taken away. */
async function everything(): Promise<Map<string, string[]>> {
  const all = new Map<string, string[]>();
  for (const table of await tables()) all.set(table, (await sql(`select (to_jsonb(t) - '{checked_at,version,asked_at,again_at,last_started_at,left_at}'::text[]${table === "removed" ? " - 'at'" : table === "events" || table === "alert_firings" ? " - 'id'" : table === "leases" ? " - 'until'" : ""})::text as row from frondsight.${table} t`)).map(row => row.row).sort());
  return all;
}

describe("a restore to an earlier moment", () => {
  it("shows first what would go, and changes nothing", async () => {
    await makeMoment(); await liveOn(); const file = await exported();
    await reset(); await makeMoment(); const restored = await everything();
    expect(apply(file)).toEqual([
      expect.stringMatching(/^Taken away between \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC and \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC:$/),
      "  1 workspace deleted", "  2 sites deleted", "  1 person deleted", "  1 account erased", "  2 users erased", "  2 Stripe customers erased", "  3 leads erased", "  2 payments kept out", "  1 visitor erased", "  16 events of theirs erased",
      "  1 site closed", "  1 workspace suspended", "  2 API keys deleted", "  2 connected apps disconnected", "  1 invitation withdrawn or used", "  1 link in a mail used", "  1 person removed from a workspace", "  1 way to sign in taken away", "  1 device for messages removed", "  1 message of every morning ended",
      "  3 databases disconnected", "  2 Stripe accounts disconnected", "  1 payment provider disconnected", "  1 database switched off", "  1 link to a page ended", "  1 address for messages removed", "  1 source of notes removed", "  1 service outside disconnected", "  2 addresses of somebody's own taken away",
      "From the newest moment:", "  1 plan as it was bought", "  1 API key as it is now", "  1 role", "  1 password", "  3 addresses", "  1 link to a page", "  1 address for messages", "  1 source of notes", "  1 key of a payment provider", "  1 sign-in at a service outside", "  1 mail that somebody does not want any more", "",
      `The workspace Delta (${DELTA}) was made since then. Its admins: dan@example.com. It pays, as cus_delta at Stripe.`, "sam@example.com came to Acme since then, and has to be invited again.", "",
      "Nothing was changed yet. The newest moment may be the damaged one, so compare these numbers with what you know.", "To do it: the same command with --yes",
    ]);
    expect(await everything()).toEqual(restored);
  });

  it("leaves nothing behind that the newest moment no longer has", async () => {
    await makeMoment(); await liveOn(); const file = await exported(), newest = await everything();
    await reset(); await makeMoment();
    expect(apply(file, "--yes").at(-1)).toBe("Done. Everything else is as it was at the restored moment.");
    const left = await everything(), more = [...left].flatMap(([table, rows]) => rows.filter(row => !newest.get(table)!.includes(row)).map(row => `${table}: ${row}`));
    expect(more).toEqual([]);
    // What is missing is what was made since, and nothing else.
    const fewer = [...newest].flatMap(([table, rows]) => rows.filter(row => !left.get(table)!.includes(row)).map(row => `${table}: ${JSON.parse(row).id ?? JSON.parse(row).workspace_id ?? JSON.parse(row).name}`)).sort();
    expect(fewer).toEqual([`billing: ${DELTA}`, `members: ${DAN}`, `members: ${SAM}`, `workspace_members: ${ACME}`, `workspace_members: ${DELTA}`, `workspaces: ${DELTA}`]);
    // Stripe is asked anew about everybody.
    expect((await sql("select workspace_id, checked_at from frondsight.billing order by 1"))).toEqual([{ workspace_id: ACME, checked_at: new Date(0) }, { workspace_id: GAMMA, checked_at: new Date(0) }]);
  });

  it("says nothing of the open demo, which is made anew by itself, and leaves a site of that name to its team", async () => {
    const demo = async (n: number, name: string) => { await insert("workspaces", { id: id(n), name: "Demo", created_at: before }); await makeSite("demo", { workspace_id: id(n), name, created_at: before }); }, left = () => sql("select workspace_id, name from frondsight.sites where id = 'demo'");
    await makeMoment(); await demo(98, "Tableside"); await goesOn(); let file = await exported(); await reset(); await makeMoment(); await demo(99, "The one of yesterday");
    const said = await applyHere(file); expect(said.slice(1, 3)).toEqual(["  nothing that is still here", ""]); expect(said.join(" ")).not.toMatch(/demo|tableside|yesterday/i); expect(await left()).toEqual([]);
    await reset(); await makeMoment(); await makeSite("demo", { workspace_id: ACME, name: "Ours" }); await goesOn(); file = await exported(); await reset(); await makeMoment(); await makeSite("demo", { workspace_id: ACME, name: "Ours" }); await applyHere(file); expect(await left()).toEqual([{ workspace_id: ACME, name: "Ours" }]);
  });

  it("can be done twice, and goes on after it was stopped", async () => {
    await makeMoment(); await liveOn(); const file = await exported(); vi.clearAllMocks();
    await reset(); await makeMoment();
    vi.mocked(endSubscription).mockRejectedValueOnce(new Error("Stripe did not answer.")); const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await applyHere(file)).at(-1)).toBe("Done, except for 1 workspace that could not be deleted yet. The background work tries that again every few minutes."); expect(said.mock.calls.flat().join(" ")).toContain("Stripe did not answer."); said.mockRestore();
    expect((await sql("select id from frondsight.workspaces where id = $1", [BETA]))).toHaveLength(1); expect(await sql("select 1 from frondsight.workspace_members where workspace_id = $1", [BETA])).toEqual([]);
    expect(await applyHere(file)).toContain("  1 workspace deleted"); expect((await sql("select id from frondsight.workspaces where id = $1", [BETA]))).toHaveLength(0);
    const once = await everything();
    expect((await applyHere(file)).slice(1, 3)).toEqual(["  nothing that is still here", ""]); expect(await everything()).toEqual(once);
    // Nobody hears a second time that their workspace was deleted.
    expect(writeToAdmins).not.toHaveBeenCalled(); expect(tellGone).not.toHaveBeenCalled();
  });

  it("does not repeat the damage: what is missing without having been deleted stays, with its people and keys", async () => {
    await makeMoment(); await goesOn();
    await sql("delete from frondsight.workspaces where id = $1", [GAMMA]); await sql("delete from frondsight.sites where id = 'shop'"); await sql("delete from frondsight.members where id = $1", [LEE]);
    const file = await exported();
    await reset(); await makeMoment(); const restored = await everything();
    const said = await applyHere(file);
    expect(said.slice(1)).toEqual(["  nothing that is still here", "", "1 workspace is missing in the newest moment without having been deleted by anybody. It stays here, with everything that belongs to it.", "2 sites are missing in the newest moment without having been deleted by anybody. They stay here, with everything that belongs to them.", "1 person is missing in the newest moment without having been deleted by anybody. It stays here, with everything that belongs to it.", "", "Done. Everything else is as it was at the restored moment."]);
    expect(await everything()).toEqual(restored);
  });

  it("says when nobody is left who could look after a workspace", async () => {
    await makeMoment(); await goesOn();
    await insert("members", { id: SAM, email: "sam@example.com", password_hash: "x" }); await insert("workspace_members", { workspace_id: GAMMA, member_id: SAM, role: "admin" }); await sql("delete from frondsight.workspace_members where member_id = $1", [CY]); const file = await exported();
    await reset(); await makeMoment();
    const said = await applyHere(file); expect(said).toContain("  1 person removed from a workspace"); expect(said).toContain(`Gamma has no admin any more, because all of them came since then. Once one of them has signed up again: admin ${GAMMA} <email> --yes`); expect(said).toContain("sam@example.com came to Gamma since then, and has to be invited again.");
  });

  it("lets a key go on in the name that it has by now, and do no more than it did there", async () => {
    const token = (n: number) => `fs_write_${"x".repeat(20)}${n}`, opens = async (n: number, right: "send" | "erase" = "send") => (await siteForKey(new Headers({ authorization: `Bearer ${token(n)}` }), "write", right))?.id ?? null;
    /** Lee made five keys, a link, an address for messages and a source of notes, and may change things. */
    const leesOwn = async () => {
      await sql("update frondsight.workspace_members set role = 'editor' where member_id = $1", [LEE]);
      for (const n of [1, 2, 3, 4, 5]) await insert("api_keys", { id: id(90 + n), site_id: "shop", name: `Key ${n}`, kind: "write", prefix: "fs_write", hash: sha256(token(n)), rights: ["send", "erase"], created_by: LEE, created_at: before });
      await sql("update frondsight.shares set created_by = $1", [LEE]); await sql("update frondsight.hooks set created_by = $1", [LEE]); await sql("update frondsight.note_sources set created_by = $1", [LEE]);
    };
    await makeMoment(); await leesOwn(); await goesOn(); expect(await opens(1)).toBe("shop"); expect(await opens(1, "erase")).toBeNull();
    // Jo removes them and keeps the first key, Sam came since then and has the others: as an admin, as an editor, as a viewer, and as somebody who sees another site.
    await sql("delete from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [ACME, LEE]);
    for (const [n, person, role, only_sites] of [[2, SAM, "admin", null], [3, DAN, "editor", null], [4, id(20), "viewer", null], [5, id(21), "editor", ["blog"]]] as [number, string, string, string[] | null][]) { await insert("members", { id: person, email: `new-${n}@example.com`, password_hash: "x" }); await insert("workspace_members", { workspace_id: ACME, member_id: person, role, only_sites }); await sql("update frondsight.api_keys set created_by = $1 where id = $2", [person, id(90 + n)]); }
    await sql("update frondsight.api_keys set created_by = $1, rights = '{send}' where id = $2", [JO, id(91)]); await sql("update frondsight.shares set created_by = $1", [JO]); await sql("update frondsight.hooks set created_by = $1", [JO]); await sql("update frondsight.note_sources set created_by = $1", [SAM]); await sql("update frondsight.workspaces set owner_id = $1 where id = $2", [SAM, ACME]);
    const now = async () => { const all: Record<string, (string | null)[]> = {}; for (const n of [1, 2, 3, 4, 5]) all[n] = [await opens(n), await opens(n, "erase")]; return all; }, newest = await now(), file = await exported(); expect(newest).toEqual({ 1: ["shop", null], 2: ["shop", "shop"], 3: ["shop", null], 4: [null, null], 5: [null, null] });
    await reset(); await makeMoment(); await leesOwn(); const said = await applyHere(file);
    expect(await now()).toEqual(newest); expect(said).toContain("  2 API keys deleted"); expect(said).toContain("  3 API keys as they are now");
    expect(await sql("select id, created_by, rights from frondsight.api_keys where id = any($1) order by id", [[91, 92, 93, 94, 95].map(id)])).toEqual([{ id: id(91), created_by: JO, rights: ["send"] }, { id: id(92), created_by: null, rights: ["send", "erase"] }, { id: id(93), created_by: null, rights: ["send"] }]);
    expect(await sql("select distinct created_by from frondsight.shares union all select distinct created_by from frondsight.hooks union all select distinct created_by from frondsight.note_sources")).toEqual([{ created_by: JO }, { created_by: JO }, { created_by: null }]);
    expect(said).toContain(`new-2@example.com came to Acme since then, and has to be invited again. It was theirs by then, so once they are an admin there: owner ${ACME} new-2@example.com --yes`); expect(said).toContain("new-3@example.com came to Acme since then, and has to be invited again.");
  });

  it("is refused when the file begins later than the restored moment ends", async () => {
    await makeMoment(); await liveOn(); const file = await exported();
    await reset(); await makeMoment(); await sql("update frondsight.leases set until = $1", [inDays(-4)]); const restored = await everything();
    await expect(applyHere(file)).rejects.toThrow(/^This database ends at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC, and the file begins later\. What was taken away in between would stay\. Make the file again: removals export "/);
    expect(await everything()).toEqual(restored);
  });

  it("keeps an address that somebody else has here", async () => {
    await makeMoment(); await goesOn();
    await sql("delete from frondsight.members where id = $1", [LEE]); await sql("update frondsight.members set email = 'lee@example.com' where id = $1", [JO]); const file = await exported();
    await reset(); await makeMoment();
    expect(await applyHere(file)).toContain("jo@example.com is lee@example.com by now. That address belongs to somebody else here, so it was not changed.");
    expect((await sql("select email from frondsight.members where id = any($1) order by 1", [[JO, LEE]])).map(row => row.email)).toEqual(["jo@example.com", "lee@example.com"]);
  });
});
/** In this process, where a stand-in for Stripe can fail. */
async function applyHere(file: string): Promise<string[]> { const said: string[] = []; const { applyRemovals } = await import("../scripts/removals.ts"); await applyRemovals(file, true, line => said.push(line)); return said; }

describe("the file", () => {
  it("is refused when it does not come from the newest moment", async () => {
    await makeMoment();
    await expect(operate(["removals", "export", since.toISOString()])).rejects.toThrow(/^Nothing in this database is newer than \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC\. Run this on the newest moment, and not on the one that was restored\.$/);
    await goesOn();
    const { said, notes } = await lines("removals", "export", since.toISOString()); expect(said).toHaveLength(1); expect(JSON.parse(said[0])).toMatchObject({ frondsight: "removals" }); expect(notes).toEqual([expect.stringContaining("The file is as secret as the database")]);
    await reset(); await expect(operate(["removals", "export", "2026-01-01"])).rejects.toThrow("Nothing in this database is newer");
  });
  it("is refused when it is another one, or was cut off", async () => {
    await makeMoment(); await goesOn(); const file = await exported();
    for (const text of ["", "null", "[]", "{}", "hello", file.slice(0, -100), JSON.stringify({ ...JSON.parse(file), keys: undefined }), JSON.stringify({ ...JSON.parse(file), frondsight: "x" })]) await expect(applyHere(text), text.slice(0, 20)).rejects.toThrow("This is not a whole file from removals export.");
  });
  it("takes a moment the way people write it, in UTC", () => {
    for (const text of ["2026-12-20 14:00", "2026-12-20T14:00:00Z", " 2026-12-20  14:00 UTC ", "2026-12-20 14:00:00+00", "2026-12-20 15:00+01:00", "2026-12-20 09:00-0500", "2026-12-20T14:00:00.000Z"]) expect(moment(text).toISOString(), text).toBe("2026-12-20T14:00:00.000Z");
    expect(moment("2026-12-20").toISOString()).toBe("2026-12-20T00:00:00.000Z");
    for (const text of ["", "yesterday", "20.12.2026", "2026-13-01", "2026-02-31", "14:00", "2026-12-20 25:00", "2026-12-20 14:00 CET"]) expect(() => moment(text), text).toThrow("Write the moment like this, in UTC: \"2026-12-20 14:00\"");
  });
  it("knows of every table whether something in it can be taken away", async () => {
    // What a restore brings back here may stay, because nobody loses or gets anything by it. Whoever adds a table adds it to PARTS or HOLDS in scripts/removals.ts, or here.
    const STAYS = {
      "as it was at the restored moment, like the rest of the site": "alert_rules campaigns channel_rules crawls event_names funnels imported imports links notes seen_hosts segments site_icons skipped spend subscription_changes",
      "how far some work got, or what it does next": "alert_queue chores crawl_ids leases migrations operator_notes outside_answers signals source_cursors usage usage_sites",
      "is over after minutes or days, and goes by itself": "daily_salts oauth_devices", "says only what happened": "agreements changes trials", "belongs to nobody": "oauth_clients rates",
    }, known = [...Object.values(PARTS), ...HOLDS].map(({ table }) => table);
    expect([...new Set([...known, "migrations", ...Object.values(STAYS).flatMap(names => names.split(" "))])].sort()).toEqual([...await tables(), "migrations"].sort());
    expect(Object.values(STAYS).flatMap(names => names.split(" ")).filter(name => known.includes(name))).toEqual([]);
  });
  it("covers every table that holds ids of a customer's customers", async () => {
    const known = (await sql("select table_name || '.' || column_name as place from information_schema.columns where table_schema = 'frondsight' and column_name in ('account_id', 'user_id', 'customer_id', 'visitor_id') and table_name <> 'billing' order by 1")).map(row => row.place);
    // A new one belongs into HOLDS in scripts/removals.ts, and into this list.
    expect(known).toEqual(["alert_firings.account_id", "checkouts.customer_id", "checkouts.user_id", "events.account_id", "events.user_id", "events.visitor_id", "leads.account_id", "leads.user_id", "leads.visitor_id", "sent.account_id", "sessions.account_id", "sessions.user_id", "sessions.visitor_id", "stripe_customers.account_id", "stripe_customers.customer_id", "subscriptions.account_id", "subscriptions.customer_id", "users.account_id"]);
  });
});
