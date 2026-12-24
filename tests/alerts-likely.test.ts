import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { formOf } from "../lib/alerts/form.ts";
import { likelyText } from "../lib/alerts/kinds.ts";
import { likelyNow, noteRisen, sayRisen, tellRisen } from "../lib/alerts/likely.ts";
import { previewRule } from "../lib/alerts/preview.ts";
import { parseRule } from "../lib/alerts/rules.ts";
import { removeRule, saveRule, switchRule } from "../lib/alerts/save.ts";
import { runChores } from "../lib/chores/run.ts";
import { scores } from "../lib/chores/scores.ts";
import type { Chore } from "../lib/chores/types.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { addHook, testHook } from "../lib/hooks/hooks.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { addDevice } from "../lib/push/devices.ts";
import { pushKey } from "../lib/push/send.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { openPushService } from "./push-service.ts";

/* Accounts that came up to the highest step of "Likely to pay" in the night, told once. */

const holder = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightKept?: unknown };
let chats: Awaited<ReturnType<typeof openChats>>, push: Awaited<ReturnType<typeof openPushService>>, undo: () => void;
beforeAll(async () => { chats = await openChats(); push = await openPushService((undo = hostedOn(), pushKey())); });
beforeEach(async () => { await reset(); delete holder.__frondsightKept; holder.__frondsightOutside = { instead: to => push.instead(to) ?? chats.instead(to) }; });
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); await push.close(); undo(); await stop(); });

/** The clock of a site where it is noon right now. What waits for the night there begins at two, so by the clock of UTC these tests would fail in the first two hours of each day. */
const east = 12 - new Date().getUTCHours(), noon = east ? `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}` : "UTC";
const quiet = async () => {}, fresh = async (): Promise<Site> => { forgetSite("s1"); return (await siteById("s1", true))!; };
async function shop(extra = {}) { const slack = chats.slack(); await makeSite("s1", { name: "Shop", currency: "EUR", timezone: noon, score: true, slack_webhook_enc: encrypt(slack.url), ...extra }); return { slack, site: await fresh() }; }
/** Three quarters of those who invited somebody paid a week later, and one in 25 of the others. Those in `late` began five days ago, when nobody has paid yet, and some of them invited on the day after. */
async function company(late: string[], invited: string[], accounts = 300) {
  const day = "interval '1 day'";
  await sql(`insert into frondsight.accounts (site_id, id, created_at, first_seen_at, last_seen_at, channel) select 's1', 'c' || i, now() - (40 + i) * ${day}, now() - (40 + i) * ${day}, now() - (30 + i) * ${day}, 'Direct' from generate_series(1, $1::int) i`, [accounts]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, path) select 's1', now() - (40 + i) * ${day} + d * ${day} + interval '1 minute', '$pageview', 'browser', 'c' || i, '/' from generate_series(1, $1::int) i, generate_series(0, 4, 2) d`, [accounts]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id) select 's1', now() - (39 + i) * ${day}, 'invited', 'server', 'c' || i from generate_series(4, $1::int, 4) i`, [accounts]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency) select 's1', now() - (32 + i) * ${day}, 'invoice_paid', 'server', 'c' || i, 100, 'EUR' from generate_series(1, $1::int) i where (i % 4 = 0 and i % 16 <> 0) or i % 25 = 1`, [accounts]);
  await sql(`insert into frondsight.accounts (site_id, id, created_at, first_seen_at, last_seen_at, channel) select 's1', id, now() - 5 * ${day}, now() - 5 * ${day}, now() - ${day}, 'Direct' from unnest($1::text[]) id`, [late]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, path) select 's1', now() - 5 * ${day} + d * ${day} + interval '1 minute', '$pageview', 'browser', id, '/' from unnest($1::text[]) id, generate_series(0, 2) d`, [late]);
  await invite(invited, 4);
  await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "$pageview" }, { event: "invited", label: "Invited somebody" }]) });
}
const invite = (ids: string[], daysAgo: number) => sql("insert into frondsight.events (site_id, ts, name, source, account_id) select 's1', now() - $2::int * interval '1 day', 'invited', 'server', id from unnest($1::text[]) id", [ids, daysAgo]);
/** The chore of one night. The next one learns anew. */
const night = async () => { if (!(await sql("select 1 from frondsight.chores where id = 'scores' and site_id = 's1'")).length) await runChores("quick", { chores: [scores as Chore], fresh: true }); await sql("update frondsight.chores set next_at = now(), state = state || '{\"day\": \"2020-01-01\"}'::jsonb where id = 'scores'"); await runChores("quick", { chores: [scores as Chore], fresh: true }); await sendDue(quiet); };
const stepOf = async (id: string) => (await sql("select score from frondsight.accounts where site_id = 's1' and id = $1", [id]))[0].score, texts = (slack: { seen: { text: string }[] }) => slack.seen.map(message => message.text);
const add = async () => saveRule(await fresh(), { kind: "likely", config: {} });

describe("an account that is likely to pay", () => {
  it("is told in the night in which it comes up, once, and not when a site is rated for the first time", async () => {
    const { slack } = await shop(); await company(["keen", "idle", "late"], ["keen"]); await add(); await night(); expect(await stepOf("keen")).toBe(5); expect(texts(slack)).toEqual([]);
    // Whoever stands there already is no news the night after either.
    await night(); expect(texts(slack)).toEqual([]); await invite(["late"], 3); await night(); expect(await stepOf("late")).toBe(5);
    expect(texts(slack)).toHaveLength(1); expect(texts(slack)[0]).toMatch(/^Likely to pay: late\nIt came up to the step "Very likely"\.\n(?:•|-)? ?Invited somebody, as \d+ of 100 who paid did and \d+ of 100 others\./); expect(slack.seen[0].links).toEqual(["https://stats.example.com/s1/accounts/late"]);
    // It falls, and comes up again.
    await sql("update frondsight.accounts set score = 3 where id = 'late'"); await night(); expect(await stepOf("late")).toBe(5); expect(slack.seen).toHaveLength(1);
  });
  it("comes with all others of the same night in one message, by name and with what speaks for each", async () => {
    const { slack } = await shop({ account_label_prop: "name" }); await company(["a", "b", "c", "idle"], []); await add(); await night(); await sql("update frondsight.accounts set props = '{\"name\": \"Acme\"}' where id = 'a'"); await invite(["a", "b", "c"], 2); await night();
    expect(texts(slack)).toHaveLength(1); expect(texts(slack)[0]).toMatch(/^3 accounts are likely to pay\nThey came up to the step "Very likely"\. This is what speaks for each of them\.\n/); expect(texts(slack)[0]).toMatch(/\nAcme \(a\): Invited somebody\. /); expect(texts(slack)[0]).not.toMatch(/of 100|idle/); expect(slack.seen[0].links.at(-1)).toBe("https://stats.example.com/s1/accounts?sort=likely");
    const [row] = await sql("select account_id, about from frondsight.sent"); expect(row.account_id).toBeNull(); expect(row.about.accounts.sort()).toEqual(["a", "b", "c"]);
    // Whoever is erased takes the message along.
    await eraseAccount("s1", "b"); expect(await sql("select 1 from frondsight.sent")).toEqual([]); expect(await sql("select 1 from frondsight.alert_firings where account_id = 'b'")).toEqual([]);
  });
  it("is told to nobody without an alert, and to each alert that is on", async () => {
    const { site } = await shop(); await insert("accounts", { site_id: "s1", id: "x", created_at: new Date(), first_seen_at: new Date(), score: 5, score_why: "[]" }); const weights = { signs: [] };
    await noteRisen("s1", ["x"]); await tellRisen(site, weights); expect(await sql("select 1 from frondsight.sent")).toEqual([]);
    const [one, off] = [await add(), await add()]; await switchRule("s1", off, false); await noteRisen("s1", ["x"]); await noteRisen("s1", ["x"]); await tellRisen(site, weights); await tellRisen(site, weights); expect(await sql("select rule_id, account_id from frondsight.sent")).toEqual([{ rule_id: one, account_id: "x" }]);
    await switchRule("s1", off, true); await tellRisen(site, weights); expect(await sql("select 1 from frondsight.sent")).toHaveLength(1); await removeRule("s1", one); expect(await sql("select 1 from frondsight.alert_firings")).toEqual([]);
  });
  it("stays unnamed on a phone, and is named for a program", async () => {
    const { site } = await shop({ slack_webhook_enc: null }), ann = await makeMember("ann@example.com", "admin", (await fresh()).workspace_id), browser = push.browser(); await addDevice(ann.id, { address: browser.address, userAgent: UA }); const own = await addHook("s1", { id: ann.id, admin: true }, { address: "https://hooks.example.com/in" }), program = chats.channel("https://hooks.example.com/in", own.secret); await testHook(site, own.hook.id); program.came.length = 0;
    await insert("accounts", { site_id: "s1", id: "secret-corp", created_at: new Date(), first_seen_at: new Date(), score: 5, score_why: "[]" }); await saveRule(await fresh(), { kind: "likely", config: {}, where: [`phone:${ann.id}`, `hook:${own.hook.id}`] }); await noteRisen("s1", ["secret-corp"]); await tellRisen(await fresh(), { signs: [] }); await sendDue(quiet);
    expect(browser.shown).toMatchObject([{ title: "Likely to pay", body: 'It came up to the step "Very likely".' }]); expect(JSON.parse(program.came[0].body)).toMatchObject({ type: "alert.accounts", data: { alerts: [{ name: "An account is likely to pay", kind: "likely", accounts: [{ id: "secret-corp" }] }], message: { subject: "Likely to pay: secret-corp" } } });
  });
});

describe("the form", () => {
  it("offers it where accounts are rated, shows a real one, and says why nobody knows", async () => {
    const { site } = await shop(), rule = parseRule({ kind: "likely", config: {} }), look = async () => previewRule(await fresh(), rule, {}); expect((await formOf(site, "admin")).kinds).toContain("likely");
    expect((await look()).likely).toEqual({ why: "It is being worked out for the first time. Look again in a few minutes. Nothing is sent about accounts until then." });
    await company(["keen", "idle"], ["keen"]); await night(); expect(await look()).toMatchObject({ likely: { now: 1 }, message: { subject: "Likely to pay: keen", lines: [expect.stringContaining("Invited somebody, as ")], from: "With an account at the highest step now." } });
    // Whoever has paid stands there no more, from this moment on.
    await insert("events", { site_id: "s1", ts: new Date(), name: "invoice_paid", source: "server", account_id: "keen", revenue: 10, currency: "EUR" }); expect(await look()).toMatchObject({ likely: { now: 0 }, message: { subject: "Likely to pay: acct_1024", from: "With a made-up example, because no account stands at the highest step." } });
    await sql("update frondsight.sites set score = false"); expect(await likelyNow(await fresh())).toMatchObject({ off: true }); expect((await formOf(await fresh(), "admin")).kinds).not.toContain("likely");
  });
  it("says how many stand there", () => {
    expect([likelyText({ now: 0 }, "account", "accounts"), likelyText({ now: 1 }, "team", "teams"), likelyText({ now: 1200 }, "account", "accounts"), likelyText({ why: "Nobody knows." }, "account", "accounts")]).toEqual([
      "No account stands at the highest step now.", "1 team stands at the highest step now. Messages go out about those that come after.", "1,200 accounts stand at the highest step now. Messages go out about those that come after.", "Nobody knows.",
    ]);
  });
  it("names an account without any sign too", () => {
    const site = { id: "s1", name: "Shop", timezone: "UTC", account_noun: "account" } as Site, rule = { id: "r", name: "Rule", kind: "likely" as const }, found = (id: string, signs: string[] = []) => ({ account_id: id, since: new Date(), props: null, signs });
    expect(sayRisen(site, rule, [found("a"), found("b", ["Came by Email, as 9 of 100 who paid did and 2 of 100 others.", "Has 3 people or more, as 80 of 100 who paid did and 20 of 100 others."])]).lines!.map(line => line.text)).toEqual(["a", "b: Came by Email. Has 3 people or more"]);
    expect(sayRisen(site, rule, Array.from({ length: 130 }, (_, i) => found(`a${i}`)))).toMatchObject({ footer: "And 110 more.", facts: { alerts: [{ more: 30 }] } });
  });
});
