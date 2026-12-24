/** What the cards of a database and of a payment provider say on both kinds of install, and that nothing secret comes to the browser with them. */
import { signedIn } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Settings from "../app/[site]/settings/page.tsx";
import { saveProducts } from "../app/actions/payments.ts";
import { Providers } from "../components/app/providers.tsx";
import { OnlySome } from "../components/settings/products.tsx";
import { hosted } from "../lib/core/env.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { clock, date } from "../lib/format.ts";
import { MOST, type Choice } from "../lib/payments/sold.ts";
import { lookTwice, toldAll } from "../lib/payments/twice.ts";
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
  return { jo, workspace, plans: `/workspace/${workspace}`, tab: async (name: "database" | "payments", open?: string, who = jo) => {
    const html: string = await who.show(props => createElement(Providers, { service: { hosted: hosted(), support: "support@example.com" }, children: createElement(Settings as ComponentType<any>, props) }), { site: "s1" }, { tab: name, ...(open ? { open } : {}) });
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
  const day = (days: number) => date(ago(days * 1_440), "Europe/Stockholm");

  it("says when a key fails, and that it is tried again once somebody has asked for it", async () => {
    const failed = { error: "Stripe does not know this key any more.", counts: '{"failed": 1}' }, { tab } = await siteIn("active"); await link(failed); const { words } = await tab("payments", "stripe");
    expect(words).toMatch(/Stripe Failing Close.*Last tried 4 min ago, and tried again by itself, with the key that ends in 7890\..*Stripe could not be read.*does not know this key any more\..*Ask now.*Use another key/); expect(words).not.toContain("Waiting");
    await sql("update frondsight.stripe_connections set asked_at = null"); expect((await tab("payments")).words).toMatch(/Stripe Failing Manage.*It is tried again in a moment, with the key.*does not know this key any more\./);
    // Whoever asked for it sees at once that it failed again, and is not left waiting for something that comes in half an hour.
    await sql("update frondsight.stripe_connections set asked_at = now()"); await other({ asked_at: ago(0), error: "Polar does not know this token any more.", counts: '{"failed": 2}' });
    const again = (await tab("payments")).words; for (const name of ["Stripe", "Polar"]) expect(again).toMatch(new RegExp(`${name} Failing (?:(?!Failing).)*Last tried just now, and tried again by itself, with the key`)); expect(again).not.toContain("in a moment");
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
    const { words } = await tab("payments"); expect(words).toMatch(/Polar ?, Acme Ends soon Test version .*1 payment\. Asked 4 min ago, with the key that ends in x9Qz\..*The key ends on .*Make a new one, and paste it under Use another key\..*may not read disputes.*Stripe Not connected.*Paddle Not connected.*WooCommerce Not connected.*1 payment from before is still here\..*Another one/);
    expect(words.match(/Polar/g)!.length).toBeLessThan(6);
  });

  it("asks nobody for a webhook that they never set up, where the secret is made here", async () => {
    const { tab } = await siteIn("active"), said = async () => (await tab("payments", "woocommerce")).words; await other({ provider: "woocommerce", secret_enc: encrypt("made-here-for-the-shop"), heard_at: ago(600) }); await paid("woocommerce", 0);
    let words = await said(); expect(words).toContain("Set up a webhook"); expect(words).toContain("made-here-for-the-shop"); expect(words).not.toMatch(/Nothing has come yet|webhook said nothing/);
    // One message shows that it is there. A payment that comes without one is worth a word from then on.
    await sql("update frondsight.payment_connections set counts = '{\"messages\": 1}'"); words = await said(); expect(words).toMatch(/Somebody has paid, and the webhook said nothing about it.*How the webhook is set up/);
    await sql("update frondsight.payment_connections set heard_at = now()"); expect(await said()).toMatch(/It works\. The last message came just now\./);
  });

  it("does not promise that messages come at once where they wait over there until we ask", async () => {
    const { tab } = await siteIn(), said = async () => (await tab("payments", "creem")).words; await other({ provider: "creem", key_enc: encrypt(`creem_${SECRET}`), secret_enc: encrypt("made-over-there"), counts: '{"hook": "wh_1"}' });
    expect(await said()).toContain("Creem says at once when somebody pays."); await sql("update frondsight.payment_connections set settings = '{\"queue\": \"wh_1\"}'");
    let words = await said(); expect(words).toContain("Creem cannot reach this address. What it has to say waits over there, and is fetched each time it is asked."); expect(words).not.toMatch(/at once when somebody pays|Set up a webhook|Paste the key once more/);
    // It has moved to the internet since then, and a new key is all it takes.
    process.env.PUBLIC_URL = "https://stats.example.com"; words = await said(); delete process.env.PUBLIC_URL; expect(words).toContain("What Creem has to say waits over there, and is fetched each time it is asked. Paste the key once more, and it tells us at once."); expect(words).not.toContain("cannot reach");
  });

  it("shows payments that count twice side by side, with the short name that an account has everywhere", async () => {
    const { workspace, tab } = await siteIn("active"), account = "7f4d7560-65db-4bd0-87f3-c17a59f77099"; await link({ connected_at: ago(90_000) }); for (const [source, key] of [["server", "s"], ["stripe", "st"]]) await paid(source, 3, { account_id: account, dedupe_key: `${key}:in_1MtHbELkdIwHu7` });
    await toldAll("s1"); await lookTwice((await siteById("s1"))!); const { words } = await tab("payments"); expect(words).toMatch(/One payment came from your server and from Stripe Both are counted, so revenue is EUR 20 too high\. Look at the newest ones When Amount Yours Theirs .*EUR 20 Payment received 7f4d7560 Payment received Stripe .*Count only Stripe's from now on.*They are different payments/); expect(words).not.toContain(account);
    // Whoever may not say which of the two counts is told all the same.
    const vic = (await tab("payments", undefined, await signedIn(await makeMember("vic@example.com", "viewer", workspace)))).words; expect(vic).toContain("One payment came from your server and from Stripe"); expect(vic).not.toMatch(/Count only|They are different/);
  });

  it("names another site with the same account, to whoever may open that one", async () => {
    const { workspace, tab } = await siteIn("active"), also = async (over: Record<string, unknown> = {}) => { await other({ counts: '{"shop": "org_1"}', ...over }); };
    await makeSite("s2", { workspace_id: workspace, name: "Acme Shop" }); await also(); await also({ site_id: "s2" }); await link(); await link({ site_id: "s2" }); for (const site_id of ["s1", "s2"]) await paid("stripe", 3, { site_id });
    const { words } = await tab("payments"); for (const name of ["Stripe", "Polar"]) expect(words).toContain(`This ${name} account is also connected to Acme Shop. Both sites count all of its payments.`);
    // The same number in the sandbox is another account, whose payments are not real ones.
    await sql("update frondsight.payment_connections set test = true where site_id = 's2'"); const real = (await tab("payments")).words; expect(real).toContain("This Stripe account is also connected"); expect(real).not.toContain("This Polar account"); await sql("update frondsight.payment_connections set test = false");
    // An editor of this site alone does not learn that there is another one.
    const pam = await makeMember("pam@example.com", "editor", workspace); await sql("update frondsight.workspace_members set only_sites = '{s1}' where member_id = $1", [pam.id]);
    const page = String(await (await signedIn(pam)).show(props => createElement(Providers, { service: { hosted: true, support: null }, children: createElement(Settings as ComponentType<any>, props) }), { site: "s1" }, { tab: "payments" })); expect(page).toContain("Polar"); expect(page).not.toMatch(/Acme Shop|also connected/);
  });

  describe("where only some products count", () => {
    const sold = { prod_a: "Basic", prod_b: "Pro", prod_c: "Team" }, some = (products: string[], not: string[], nameless = true) => ({ chosen: JSON.stringify({ products, not, nameless }) }), SOLD = { sold: JSON.stringify(sold) };

    it("says how many of them do, and asks about a new one whoever may answer", async () => {
      const { workspace, tab } = await siteIn("active"); await other({ ...SOLD, ...some(["prod_a"], ["prod_b"]) }); await link({ ...SOLD, ...some(["prod_a", "prod_b", "prod_c"], [], false) });
      const { words } = await tab("payments", "polar"); expect(words).toMatch(/Stripe On Manage 0 payments\..* Counts all 3 products, and no payment that names none\. .*Polar On Test version Close .* New at Polar: Team It does not count here yet\. Tick it, or save the list without it\. Choose Counts 1 of 3 products, and payments that name none\. .*Only some products/);
      expect(JSON.stringify(given.splice(0))).toContain('"id":"prod_b","name":"Pro","counts":false,"fresh":false');
      // Whoever may not choose sees that it is not all, and not what else the account sells.
      const vic = await signedIn(await makeMember("vic@example.com", "viewer", workspace)), seen = (await tab("payments", "polar", vic)).words; expect(seen).toContain("Counts 1 of 3 products, and payments that name none."); expect(seen).not.toMatch(/New at|Team|Basic|Pro\b|Only some|Choose|Manage/); expect(JSON.stringify(given)).not.toMatch(/prod_|Basic|Team/);
      // Nobody can answer in a workspace that is closed, so nobody is asked there.
      off(); await reset(); const closed = await siteIn("ended"); await other({ ...SOLD, ...some(["prod_a"], ["prod_b"]) }); const shut = (await closed.tab("payments", "polar")).words; expect(shut).toContain("Counts 1 of 3 products"); expect(shut).not.toMatch(/New at|Tick it|Only some/);
    });

    it("names them to whoever connected the account and to those who are in for every site, and to nobody else", async () => {
      const { workspace, jo, tab } = await siteIn("active"), [ivy, eve, max] = await Promise.all([["ivy", ["s1"]], ["eve", ["s1"]], ["max"]].map(async ([name, only]) => { const member = await makeMember(`${name}@example.com`, "editor", workspace, only as string[] | undefined); return { id: member.id, who: await signedIn(member) }; }));
      const by = (id: string | null) => Promise.all(["stripe_connections", "payment_connections"].map(table => sql(`update frondsight.${table} set created_by = $1`, [id]))), save = (who: typeof jo, provider: string) => who.run(() => saveProducts("s1", provider, { shown: ["prod_a", "prod_b", "prod_c"], ticked: ["prod_a", "prod_c"], nameless: true }));
      const stands = async () => (await sql("select chosen from frondsight.payment_connections union all select chosen from frondsight.stripe_connections")).map(({ chosen }) => chosen.products), start = async () => { await sql("delete from frondsight.payment_connections"); await sql("delete from frondsight.stripe_connections"); for (const row of [other, link]) await row({ ...SOLD, ...some(["prod_a"], ["prod_b"]), connected_at: ago(9) }); };
      const sees = async (who: typeof jo) => { given.splice(0); const { words } = await tab("payments", "polar", who), sent = JSON.stringify(given); return { words, sent }; }, REFUSED = (name: string) => `Only whoever connected ${name}, or an editor or an admin who is in for every site, can choose its products.`;
      for (const [connected, may, not] of [[ivy.id, [ivy.who, max.who, jo], [eve.who]], [eve.id, [eve.who, max.who, jo], [ivy.who]], [null, [max.who, jo], [ivy.who, eve.who]]] as const) {
        for (const who of may) { await start(); await by(connected); const { words, sent } = await sees(who); expect(words).toMatch(/New at Polar: Team .*Only some products/); expect(sent).toContain('"id":"prod_b","name":"Pro"'); expect(sent).not.toContain("Only whoever"); for (const provider of ["polar", "stripe"]) expect(await save(who, provider)).toEqual({ ok: true, reads: true }); expect(await stands()).toEqual([["prod_a", "prod_c"], ["prod_a", "prod_c"]]); }
        for (const who of not) {
          // They still learn that it is not all, and who can change that. Everything else that can be done with a connection is theirs.
          await start(); await by(connected); const { words, sent } = await sees(who); expect(words).toMatch(/Counts 1 of 3 products, and payments that name none\. .*Ask now Read everything again Use another key Disconnect .*Only some products/); expect(words).not.toMatch(/New at|Team|Basic|choose under Manage/); expect(sent).not.toMatch(/prod_|Basic|Team/); for (const name of ["Polar", "Stripe"]) expect(sent).toContain(REFUSED(name));
          for (const [id, name] of [["polar", "Polar"], ["stripe", "Stripe"]]) expect(await save(who, id)).toEqual({ ok: false, error: `${REFUSED(name)} Ask jo@example.com.` }); expect(await stands()).toEqual([["prod_a"], ["prod_a"]]);
        }
      }
    });

    it("says what of several sites counts where, until each of them has its own", async () => {
      const { workspace, tab } = await siteIn("active"), said = async () => (await tab("payments")).words, of = (site: string, choice: { chosen: string } | null) => Promise.all(["stripe_connections", "payment_connections"].map(table => sql(`update frondsight.${table} set chosen = $2::jsonb where site_id = $1`, [site, choice?.chosen ?? null])));
      await makeSite("s2", { workspace_id: workspace, name: "Acme Shop" }); for (const site_id of ["s1", "s2"]) { await other({ ...SOLD, site_id, counts: '{"shop": "org_1"}' }); await link({ ...SOLD, site_id }); }
      // No payment has come yet at either of them, and the products give the account away.
      let words = await said(); for (const name of ["Stripe", "Polar"]) expect(words).toContain(`This ${name} account is also connected to Acme Shop. Both sites count all of its payments. If each of them sells products of its own, choose under Manage which ones count here.`);
      expect(given.filter((props: any) => props.row?.shared).map((props: any) => props.row.guide.id).sort()).toEqual(["polar", "stripe"]); given.splice(0);
      await of("s1", some(["prod_a"], ["prod_b", "prod_c"])); words = await said(); for (const name of ["Stripe", "Polar"]) expect(words).toContain(`This ${name} account is also connected to Acme Shop. Acme Shop counts all of its payments, and so also those that count here.`); expect(given.some((props: any) => props.row?.shared)).toBe(false);
      await of("s2", some(["prod_b"], ["prod_a", "prod_c"])); expect(await said()).toContain("This Stripe account is also connected to Acme Shop. Each of these sites counts what was chosen for it.");
      await of("s1", null); expect(await said()).toContain("This Polar account is also connected to Acme Shop. Acme Shop counts only some of its products. This site counts all of them, and so also those that count there.");
      // A number that somebody made up is no sign of the same account, and neither is a sandbox beside the real one.
      await sql("delete from frondsight.payment_connections"); await sql("update frondsight.stripe_connections set sold = '{\"pro\": \"Pro\"}'"); expect(await said()).not.toContain("also connected"); await sql("update frondsight.stripe_connections set sold = $1", [SOLD.sold]); expect(await said()).toContain("also connected"); await sql("update frondsight.stripe_connections set test = true where site_id = 's2'"); expect(await said()).not.toContain("also connected");
    });

    it("says when what came before is put right, and nothing of products where nobody chose", async () => {
      const { tab } = await siteIn("active"), said = async () => (await tab("payments")).words, soon = new Date(Date.now() + 40 * 60_000); await link({ ...SOLD, ...some(["prod_a"], ["prod_b", "prod_c"], false), again_at: soon, counts: '{"chose": true}' });
      expect(await said()).toContain(`Counts 1 of 3 products. The new choice counts from now on. What was here before is put right after ${clock(soon, (await sql("select timezone from frondsight.sites"))[0].timezone)}, because everything is read again once an hour at most.`);
      await sql("update frondsight.stripe_connections set again_at = now() - interval '1 minute'"); expect(await said()).toContain("What was here before is put right in a moment.");
      await sql("update frondsight.stripe_connections set chosen = null, again_at = null, counts = '{}'"); expect(await said()).not.toMatch(/Counts|choice/);
    });

    it("lists them with everything ticked at first, and names what cannot be told apart", async () => {
      const { workspace } = await siteIn("active"), form = (over: Partial<Choice> = {}, nameless: string | null = null) => renderToStaticMarkup(createElement(Providers, { service: { hosted: true, support: null }, children: createElement(OnlySome, { siteId: "s1", id: "polar", nameless, choice: { products: [["prod_a", "Basic"], ["prod_b", "Pro"], ["prod_d", "Pro"], ["prod_c", null]].map(([id, name]) => ({ id: id!, name, counts: true, fresh: false })), nameless: true, all: true, crowded: false, due: null, ...over } }) }));
      const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), ticked = (html: string) => html.match(/aria-checked="true"/g)?.length ?? 0, all = form(); given.push({ siteId: "s1" }); expect(workspace).toBeTruthy();
      expect(ticked(all)).toBe(5); expect(text(all)).toMatch(/Basic Pro prod_b Pro prod_d prod_c Payments that name no product Save Everything counts, also what you sell later\./); expect(text(all)).not.toMatch(/Find a product|Untick/);
      const chosen = form({ all: false, nameless: false, products: Array.from({ length: 14 }, (_, n) => ({ id: `p${n}`, name: `Thing ${n}`, counts: n < 2, fresh: n === 13 })) }, "Taken by a form of your own."); expect(ticked(chosen)).toBe(2); expect(text(chosen)).toMatch(/Find a product .*Tick all Untick all .*Thing 13 New Payments that name no product Taken by a form of your own\. Save 2 of 14 products\. A new one does not count here until you tick it\./);
      // Nobody ticks five hundred of them, and whoever has done so hears that there are more.
      expect(text(form({ crowded: true }))).toBe(" This account sells more products than anybody ticks one by one, so all of them count here. "); expect(text(form({ crowded: true, all: false }))).toContain("What is not in the list does not count.");
    });

    it("takes nothing from a form that no form sends", async () => {
      const { jo } = await siteIn("active"); await other({ ...SOLD, connected_at: ago(9) }); const save = (given: unknown) => jo.run(() => saveProducts("s1", "polar", given as never)), stands = async () => (await sql("select chosen from frondsight.payment_connections"))[0].chosen; given.push({ siteId: "s1" });
      for (const wrong of [undefined, null, {}, { shown: "prod_a", ticked: "prod_a", nameless: "true" }, { shown: [["prod_a"], { id: "prod_a" }, 1, null], ticked: [["prod_a"]], nameless: 1 }]) expect(await save(wrong)).toEqual({ ok: false, error: "Tick at least one, or nothing from Polar counts here. To take in nothing at all, disconnect it." }); expect(await stands()).toBeNull();
      expect(await save({ shown: ["prod_a", "prod_b", "prod_c"], ticked: ["prod_b", "__proto__"], nameless: false })).toEqual({ ok: true, reads: true }); expect(await stands()).toEqual({ products: ["prod_b"], not: ["prod_a", "prod_c"], nameless: false });
      // What a form sends beyond its end is not looked at.
      expect(await save({ shown: ["prod_c", ...Array.from({ length: MOST }, (_, n) => `x${n}`), "prod_a"], ticked: [], nameless: true })).toEqual({ ok: true, reads: true }); expect(await stands()).toEqual({ products: [], not: ["prod_c"], nameless: true });
      // The list of an account that has been replaced since says nothing about this one.
      expect(await save({ shown: ["old_a", "old_b"], ticked: ["old_a", "old_b"], nameless: true })).toEqual({ ok: false, error: "Polar was connected anew in the meantime. Load the page again, and look at the list once more." });
    });
  });

  it("calls a full month what it is, and not a failure of the key", async () => {
    const { workspace, plans, tab } = await siteIn("active"); await link({ stage: "invoices", ok_at: null, counts: '{"customers": 91}' }); await other(); await fill(workspace); const { words, links } = await tab("payments", "stripe");
    expect(words).toMatch(/Nothing is read right now.*far more than its plan holds.*Stripe Waiting.*Waits until this workspace has room again\..*Polar Waiting.*Waits until this workspace has room again\./); expect(words).not.toMatch(/Failing|could not be read|Reading everything/); expect(links).toContain(plans); expect(words.match(/far more than its plan holds/g)).toHaveLength(1);
  });

  it.each(LOCKED)("leaves only the way out in a workspace %s", async (_, state, extra, why) => {
    const { workspace, plans, tab } = await siteIn(state, extra), before = await tab("payments"); expect(before.words).toMatch(why); expect(before.words).not.toMatch(/Make a key|Restricted key|webhook|Not connected|Another one/i);
    await link(); await other(); const { words, links } = await tab("payments", "stripe"); expect(words.match(why)).toHaveLength(1); expect(words.match(/Disconnect/g)).toHaveLength(2); expect(words).not.toMatch(/Ask now|webhook|Manage|Use another key|Read everything/i);
    expect(links.filter(link => link === plans)).toHaveLength(state === "suspended" ? 1 : 2);
    // Whoever may only read is not led to a plan that they cannot choose, and not told whom to ask for what nobody can do now.
    const seen = await tab("payments", "stripe", await signedIn(await makeMember("vic@example.com", "viewer", workspace))); expect(seen.words.match(why)).toHaveLength(1); expect(seen.words).toMatch(/Stripe .*Polar /); expect(seen.words).not.toMatch(/Disconnect|Choose a plan|Something to connect/); expect(seen.links.filter(link => link === plans)).toHaveLength(1);
  });
});
