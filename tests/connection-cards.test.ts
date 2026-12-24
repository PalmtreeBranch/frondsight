/** What the cards of a database and of a payment provider say on both kinds of install, and that nothing secret comes to the browser with them. */
import { signedIn } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { createElement, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Settings from "../app/[site]/settings/page.tsx";
import { Providers } from "../components/app/providers.tsx";
import { hosted } from "../lib/core/env.ts";
import { encrypt } from "../lib/core/secret.ts";
import { date } from "../lib/format.ts";
import type { State } from "../lib/workspace/standing.ts";

/** What the parts that run in the browser are given. All of it stands in the page, shown or not. */
const { given, watched } = vi.hoisted(() => { const given: unknown[] = []; return { given, watched: (parts: Record<string, any>) => Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, (props: object) => { given.push(props); return part(props); }])) }; });
vi.mock("@/components/app/source-card", async real => watched(await real<object>()));
vi.mock("@/components/app/source-builder", async real => watched(await real<object>()));
vi.mock("@/components/settings/payment-card", async real => watched(await real<object>()));

const SECRET = "open-sesame", NOTE = "They owe us money", ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
let off = () => {};
beforeEach(reset);
afterEach(() => { const all = JSON.stringify(given.splice(0)); off(); off = () => {}; expect(all).toContain("siteId"); for (const text of [SECRET, NOTE, '_enc"']) expect(all).not.toContain(text); });
afterAll(stop);

/** A site with its admin, in a workspace of a service that stands like this, or on an install of one's own. `tab` gives the words of a tab in its settings, and where the links there lead. */
async function siteIn(state?: State, extra?: Record<string, unknown>) {
  if (state) off = hostedOn();
  const workspace = state && await workspaceIn(state, extra); await makeSite("s1", workspace ? { workspace_id: workspace } : {}); const jo = await signedIn(await makeMember("jo@example.com", "admin", workspace)); jo.finishes = false;
  return { workspace, plans: `/workspace/${workspace}`, tab: async (name: "database" | "payments", open?: string) => {
    const html: string = await jo.show(props => createElement(Providers, { service: { hosted: hosted(), support: "support@example.com" }, children: createElement(Settings as ComponentType<any>, props) }), { site: "s1" }, { tab: name, ...(open ? { open } : {}) });
    for (const text of [SECRET, NOTE]) expect(html).not.toContain(text);
    return { words: html.replace(/<(style|script)\b.*?<\/\1>/gs, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "), links: [...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]) };
  } };
}
/** More than any plan has room for, also with what is kept free for payments. */
const fill = (workspace?: string) => insert("usage", { workspace_id: workspace, day: inDays(0), events: 100_000_000 });
const LOCKED: [name: string, state: State, extra: Record<string, unknown>, why: RegExp][] = [
  ["whose trial is over", "ended", {}, /trial of this workspace has ended/g], ["that takes nothing in any more", "ended", { ended_at: inDays(-20) }, /trial of this workspace has ended/g],
  ["that never had a plan", "new", {}, /no plan yet/g], ["that is suspended", "suspended", { suspended_for: NOTE }, /workspace is suspended/g],
];

describe("the card of a database", () => {
  const mapping = JSON.stringify({ events: [{ name: "orders", table: "shop.orders", id: "id", cursor: "at", time: "at", event: "ordered", account: "team_id" }] }), wrong = "The user name or the password is wrong.", place = "frondsight_reader@db.example.com:5432/shop";
  const source = (over: Record<string, unknown> = {}) => insert("sources", { site_id: "s1", name: "Shop", mapping, created_at: ago(9_000), ...(hosted() ? { address_enc: encrypt(`postgres://${place.replace("@", `:${SECRET}@`)}`) } : { url_env: "SOURCE_SHOP_URL" }), ...over });

  it.each<[name: string, row: Record<string, unknown>, says: string[], never: string[]]>([
    ["waits for its first turn", {}, ["Is read for the first time in a moment", " On ", "Read now"], ["Failing"]],
    ["waits after a change", { wanted_at: ago(0), last_started_at: ago(4), last_ok_at: ago(3) }, ["Is read in a moment", "Read now"], ["first time"]],
    ["is read for the first time", { last_started_at: ago(1) }, ["Reading for the first time"], ["Failing"]],
    ["has been read", { last_started_at: ago(3), last_ok_at: ago(2) }, ["Last read 2 min ago"], ["first time"]],
    ["failed", { last_started_at: ago(1), last_ok_at: ago(3), last_error: wrong }, ["Tried again in 4 minutes", "Failing", "The last read failed", wrong, "Read now"], []],
    ["is paused, whatever was wrong with it before", { enabled: false, last_started_at: ago(1), last_error: wrong }, ["Nothing is read until you resume it", "Paused", "Resume"], ["Failing", wrong, "Read now"]],
  ])("says how one is doing that %s", async (_, row, says, never) => {
    const { tab } = await siteIn("active"); await source(row); const { words } = await tab("database");
    for (const text of [place, "Connect another database", ...says]) expect(words).toContain(text); for (const text of never) expect(words).not.toContain(text);
  });

  it("calls a full month what it is, and not a failure", async () => {
    const { workspace, plans, tab } = await siteIn("active"); await source({ last_started_at: ago(1) }); await fill(workspace);
    const { words, links } = await tab("database"); expect(words).toMatch(/Waiting .*Nothing is read right now.*far more than its plan holds/); expect(words).not.toMatch(/Failing|failed/); expect(links).toContain(plans);
  });

  it.each(LOCKED)("leaves only the way out in a workspace %s", async (_, state, extra, why) => {
    const { plans, tab } = await siteIn(state, extra); await source({ last_started_at: ago(3), last_ok_at: ago(2) }); const { words, links } = await tab("database");
    expect(words.match(why)).toHaveLength(1); expect(words).toContain("Manage"); expect(words).not.toMatch(/Read now|Look at the tables|Connect another/);
    // One link is in the head of the page. A plan does not help somebody who is suspended.
    expect(links.filter(link => link === plans)).toHaveLength(state === "suspended" ? 1 : 2);
  });

  it("says that there is no room for one more before somebody looks for an address", async () => {
    const { tab } = await siteIn("trial"); await source(); await source({ name: "Billing" }); const { words } = await tab("database");
    expect(words).toContain("During the trial a workspace has room for 2 databases. Choose a plan to add more."); expect(words).not.toContain("Connect another");
  });

  it("asks for an address on a service, and says where it calls from", async () => {
    const { tab } = await siteIn("active"); process.env.OUTGOING_IP = "203.0.113.7"; const { words } = await tab("database");
    expect(words).toMatch(/Address of your database.*Where to find it.*let 203\.0\.113\.7 through/); expect(words).not.toMatch(/\.env|SOURCE_/);
  });

  it("asks for a setting on an install of one's own, and keeps the words it had there", async () => {
    const { tab } = await siteIn(); await source({ last_started_at: ago(5), last_error: wrong }); const { words } = await tab("database");
    expect(words).toMatch(/Not read yet.*Failing.*Sync now.*The last sync failed/); expect(words).not.toMatch(/Tried again|Read now|Address of your database/);
  });
});

describe("the row of a payment provider", () => {
  const link = (over: Record<string, unknown> = {}) => insert("stripe_connections", { site_id: "s1", key_enc: encrypt(`rk_live_${SECRET}`), key_end: "7890", heard_at: ago(5), asked_at: ago(4), ok_at: ago(4), ...over });
  const other = (over: Record<string, unknown> = {}) => insert("payment_connections", { site_id: "s1", provider: "polar", key_enc: encrypt(`polar_oat_${SECRET}`), key_end: "x9Qz", heard_at: ago(5), asked_at: ago(4), ok_at: ago(4), ...over });
  const paid = (source: string, days: number, over: Record<string, unknown> = {}) => insert("events", { site_id: "s1", name: "payment_received", source, revenue: 20, currency: "EUR", ts: ago(days * 1_440), dedupe_key: `${source}:${days}`, ...over });
  const day = (days: number) => date(ago(days * 1_440), "UTC");

  it("says when a key fails, and that it is tried again once somebody has asked for it", async () => {
    const failed = { error: "Stripe does not know this key any more.", counts: '{"failed": 1}' }, { tab } = await siteIn("active"); await link(failed); const { words } = await tab("payments", "stripe");
    expect(words).toMatch(/Stripe Failing Close.*Last tried 4 min ago, and tried again by itself, with the key that ends in 7890\..*Stripe could not be read.*does not know this key any more\..*Ask now.*Use another key/); expect(words).not.toContain("Waiting");
    await sql("update frondsight.stripe_connections set asked_at = null"); expect((await tab("payments")).words).toMatch(/Stripe Failing Manage.*It is tried again in a moment, with the key.*does not know this key any more\./);
    off(); await reset(); const own = await siteIn(); await link(failed); expect((await own.tab("payments", "stripe")).words).toMatch(/does not know this key any more\..*one on your own computer does not work/);
  });

  it("goes on looking until the answer is here, and not for ever where none came", async () => {
    const { tab } = await siteIn("active"), said = async () => (await tab("payments")).words; await other({ asked_at: ago(0), ok_at: ago(30) }); expect(await said()).toMatch(/Polar On .*0 payments\. Asking now, with the key/);
    await sql("update frondsight.payment_connections set asked_at = null"); expect(await said()).toContain("0 payments. Asking now, with the key"); await sql("update frondsight.payment_connections set asked_at = $1", [ago(3)]); expect(await said()).toContain("0 payments. Asked 3 min ago, with the key");
  });

  it("says how far the first read has come, whichever end it began at", async () => {
    const { tab } = await siteIn("active"), said = async () => (await tab("payments")).words; await link({ stage: "customers", ok_at: null, counts: '{"customers": 3200}' }); await other({ stage: "past", ok_at: null });
    let words = await said(); expect(words).toMatch(/Stripe Reading .*Reading everything since your first day\. 3,200 customers so far, and then the payments\./); expect(words).toMatch(/Polar Reading Test version .*Reading everything since your first day\. No payment so far\./);
    // Stripe tells of the newest first, and most of the others of the oldest.
    for (const days of [1, 40]) await paid("stripe", days); for (const days of [300, 200]) await paid("polar", days);
    words = await said(); expect(words).toContain(`2 payments so far, back to ${day(40)}.`); expect(words).toContain(`2 payments so far, from ${day(300)} to ${day(200)}.`);
  });

  it("puts those that are connected first, and says what is good to know about each", async () => {
    const { tab } = await siteIn("active"); await other({ name: "Acme", key_until: inDays(3), without: ["The key may not read disputes, so lost ones are not taken off."] }); await paid("polar", 2); await paid("woocommerce", 9);
    const { words } = await tab("payments"); expect(words).toMatch(/Polar ?, Acme Ends soon Test version .*1 payment\. Asked 4 min ago, with the key that ends in x9Qz\..*may not read disputes.*The key ends on .*Make a new one, and paste it under Use another key\..*Stripe Not connected.*Paddle Not connected.*WooCommerce Not connected.*1 payment from before is still here\..*Another one/);
    expect(words.match(/Polar/g)!.length).toBeLessThan(6);
  });

  it("asks nobody for a webhook that they never set up, where the secret is made here", async () => {
    const { tab } = await siteIn("active"), said = async () => (await tab("payments", "woocommerce")).words; await other({ provider: "woocommerce", secret_enc: encrypt("made-here-for-the-shop"), heard_at: ago(600) }); await paid("woocommerce", 0);
    let words = await said(); expect(words).toContain("Set up a webhook"); expect(words).toContain("made-here-for-the-shop"); expect(words).not.toMatch(/Nothing has come yet|webhook said nothing/);
    // One message shows that it is there. A payment that comes without one is worth a word from then on.
    await sql("update frondsight.payment_connections set counts = '{\"messages\": 1}'"); words = await said(); expect(words).toMatch(/Somebody has paid, and the webhook said nothing about it.*How the webhook is set up/);
    await sql("update frondsight.payment_connections set heard_at = now()"); expect(await said()).toMatch(/It works\. The last message came just now\./);
  });

  it("names another site with the same account, to whoever may open that one", async () => {
    const { workspace, tab } = await siteIn("active"), also = async (over: Record<string, unknown> = {}) => { await other({ counts: '{"shop": "org_1"}', ...over }); };
    await makeSite("s2", { workspace_id: workspace, name: "Acme Shop" }); await also(); await also({ site_id: "s2" }); await link(); await link({ site_id: "s2" }); for (const site_id of ["s1", "s2"]) await paid("stripe", 3, { site_id });
    const { words } = await tab("payments"); for (const name of ["Stripe", "Polar"]) expect(words).toContain(`This ${name} account is also connected to Acme Shop. Both sites count all of its payments.`);
    // An editor of this site alone does not learn that there is another one.
    const pam = await makeMember("pam@example.com", "editor", workspace); await sql("update frondsight.workspace_members set only_sites = '{s1}' where member_id = $1", [pam.id]);
    const page = String(await (await signedIn(pam)).show(props => createElement(Providers, { service: { hosted: true, support: null }, children: createElement(Settings as ComponentType<any>, props) }), { site: "s1" }, { tab: "payments" })); expect(page).toContain("Polar"); expect(page).not.toMatch(/Acme Shop|also connected/);
  });

  it("calls a full month what it is, and not a failure of the key", async () => {
    const { workspace, plans, tab } = await siteIn("active"); await link({ stage: "invoices", ok_at: null, counts: '{"customers": 91}' }); await other(); await fill(workspace); const { words, links } = await tab("payments", "stripe");
    expect(words).toMatch(/Nothing is read right now.*far more than its plan holds.*Stripe Waiting.*Waits until this workspace has room again\..*Polar Waiting.*Waits until this workspace has room again\./); expect(words).not.toMatch(/Failing|could not be read|Reading everything/); expect(links).toContain(plans); expect(words.match(/far more than its plan holds/g)).toHaveLength(1);
  });

  it.each(LOCKED)("leaves only the way out in a workspace %s", async (_, state, extra, why) => {
    const { plans, tab } = await siteIn(state, extra), before = await tab("payments"); expect(before.words).toMatch(why); expect(before.words).not.toMatch(/Make a key|Restricted key|webhook|Not connected|Another one/i);
    await link(); await other(); const { words, links } = await tab("payments", "stripe"); expect(words.match(why)).toHaveLength(1); expect(words.match(/Disconnect/g)).toHaveLength(2); expect(words).not.toMatch(/Ask now|webhook|Manage|Use another key|Read everything/i);
    expect(links.filter(link => link === plans)).toHaveLength(state === "suspended" ? 1 : 2);
  });
});
