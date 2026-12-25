import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { fakeMeta, type FakeMeta } from "./fake-meta.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Sources from "../app/[site]/sources/page.tsx";
import { chooseMetaAds, connectMetaAds, endMetaAds, forgetCosts, joinCosts, keepCosts, makeCostKey, partCosts, readMetaAds } from "../app/actions/ads.ts";
import { addSpend, importSpend, previewSpend } from "../app/actions/growth.ts";
import { POST as event } from "../app/api/v1/events/route.ts";
import { POST as spend } from "../app/api/v1/spend/route.ts";
import { fillScript } from "../lib/ads/scripts.ts";
import type { Outside } from "../lib/core/outside.ts";
import { runChores } from "../lib/chores/run.ts";
import { adsChores } from "../lib/chores/ads.ts";

const world = globalThis as unknown as { __frondsightOutside?: Outside }, DAY = 86_400_000, days = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10), TOKEN = ["EAAB", "made-up-token-for-tests"].join("");
let meta: FakeMeta, ann: Browser, vic: Browser;
beforeAll(async () => { meta = await fakeMeta(); });
afterAll(async () => { await meta.close(); await stop(); });
beforeEach(async () => {
  await reset(); await makeSite("s1", { name: "Acme", currency: "SEK" });
  ann = await signedIn(await makeMember("ann@example.com")); vic = await signedIn(await makeMember("vic@example.com", "viewer"));
  world.__frondsightOutside = { instead: url => (url.hostname === "graph.facebook.com" ? `http://127.0.0.1:${meta.port}` : undefined), wait: async () => {} };
  for (const list of [meta.tokens, meta.accounts, meta.ended, meta.reports] as { clear(): void }[]) list.clear();
  meta.asked.length = 0; meta.instead.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); delete world.__frondsightOutside; });

const page = async (who = ann) => String(await who.show(Sources, { site: "s1" }, { view: "spend" })).replaceAll("<!-- -->", "");
const send = async (key: string, body: unknown, route = spend) => { let answer!: Response; await ann.run(async () => { answer = await route(new Request("http://localhost/api/v1/spend", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) })); }); return { status: answer.status, ...(await answer.json()) }; };
const keyFor = async (platform: "google" | "microsoft" = "google") => { const made = await ann.run(() => makeCostKey("s1", platform)); if (!made.ok) throw new Error(made.error); return made.key; };
const saved = () => sql<{ day: string; source: string; campaign: string; amount: number; clicks: number | null }>("select first_day::text as day, utm_source as source, utm_campaign as campaign, amount::float8 as amount, clicks::int as clicks from frondsight.spend order by 1, 3");
const visit = (id: number, source: string, campaign: string) => insert("sessions", { id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, site_id: "s1", visitor_id: `v${id}`, started_at: new Date(Date.now() - 2 * DAY), last_at: new Date(Date.now() - 2 * DAY), pageviews: 1, entry_path: "/", exit_path: "/", channel: "Paid social", utm_source: source, utm_medium: "cpc", utm_campaign: campaign });

describe("a script in the ad account", () => {
  it("gets a key that sends costs and does nothing else", async () => {
    const key = await keyFor(), row = { date: days(1), source: "google", campaign: "spring-launch", campaignId: "21837465910", amount: 250, clicks: 12, impressions: 400 };
    expect(await send(key, { source: "google", rows: [row] })).toEqual({ status: 200, saved: 1, errors: [] });
    expect((await send(key, { event: "x" }, event)).status).toBe(403);
    expect(await sql("select name, rights from frondsight.api_keys")).toEqual([{ name: "Google Ads script", rights: ["spend"] }]);
    // The same once more changes nothing, 0 takes it away, and an empty list says that the script still runs.
    expect(await send(key, { rows: [row] })).toMatchObject({ saved: 1 }); expect(await saved()).toEqual([{ day: days(1), source: "google", campaign: "spring-launch", amount: 250, clicks: 12 }]);
    expect(await send(key, { rows: [{ ...row, amount: 0, clicks: 0, impressions: 0 }] })).toMatchObject({ status: 200, saved: 0, removed: 1 }); expect(await saved()).toEqual([]);
    expect(await send(key, { source: "google", rows: [] })).toEqual({ status: 200, saved: 0, errors: [] }); expect((await send(key, { rows: [] })).status).toBe(400);
    await vi.waitFor(async () => expect(await sql("select kind, detail from frondsight.signals")).toEqual([{ kind: "spend", detail: "google" }]));
  });

  it("runs as it stands in public/scripts, against the real address", async () => {
    const key = await keyFor(), code = fillScript(readFileSync(new URL("../public/scripts/google-ads.js", import.meta.url), "utf8"), { address: "https://analytics.example.com", key }), sent: { url: string; options: any }[] = [], rows = [["1", "Spring launch", days(1), 610.2], ["2", "Search, brand", days(1), 90.05]] as const;
    const each = <T,>(list: T[]) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++], *[Symbol.iterator]() { while (i < list.length) yield list[i++]; } }; };
    vm.runInNewContext(`${code}\nmain();`, {
      console: { log() {} }, Date, Utilities: { sleep() {}, formatDate: (date: Date) => date.toISOString().slice(0, 10) },
      AdsApp: { currentAccount: () => ({ getCustomerId: () => "123-456-7890", getName: () => "Acme", getCurrencyCode: () => "SEK", getTimeZone: () => "Europe/Stockholm" }), search: () => each(rows.map(([id, name, date, cost]) => ({ campaign: { id, name }, segments: { date }, metrics: { costMicros: String(Math.round(cost * 1e6)), impressions: "100", clicks: "3" } }))) },
      UrlFetchApp: { fetch: (url: string, options: any) => { sent.push({ url, options }); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ saved: JSON.parse(options.payload).rows.length, errors: [] }), getHeaders: () => ({}) }; } },
    });
    expect(sent.map(({ url }) => url)).toEqual(["https://analytics.example.com/api/v1/spend"]);
    expect(await send(sent[0].options.headers.Authorization.replace("Bearer ", ""), JSON.parse(sent[0].options.payload))).toMatchObject({ status: 200, saved: 2, errors: [] });
    expect((await saved()).map(({ amount, clicks }) => [amount, clicks])).toEqual([[90.05, 3], [610.2, 3]]);
    const shown = await page(); expect(shown).toContain("for 2 campaigns"); expect(shown).toContain(">Per click<");
  });

  it("is told apart from one that stopped, until somebody no longer uses it", async () => {
    await insert("signals", { site_id: "s1", kind: "spend", detail: "google", last_at: new Date(Date.now() - 6 * DAY) });
    const heard = { since: days(40), ran: days(1), heard: [{ source: "google", day: days(6), pauses: [1, 1, 1] }] };
    await insert("chores", { id: "ads-quiet", site_id: "s1", state: JSON.stringify(heard), next_at: new Date(Date.now() + DAY) });
    const { costSources } = await import("../lib/ads/quiet.ts"), { siteById } = await import("../lib/core/sites.ts"), google = async () => (await costSources((await siteById("s1", true))!)).find(one => one.source === "google");
    expect((await google())!.quiet).toContain("The last costs of Google Ads came on"); expect(await page()).toContain("I no longer use it"); expect(await page(vic)).not.toContain("I no longer use it");
    expect(await ann.run(() => forgetCosts("s1", "google"))).toEqual({ ok: true }); expect((await google())?.quiet ?? null).toBe(null);
  });
});

describe("Meta", () => {
  const ran = (day: string, amount: string, id = "120212345678900123", name = "Spring launch") => ({ day, id, name, spend: amount, shown: 100, clicks: 3 });
  const read = () => runChores("outside", { chores: adsChores, fresh: true });
  beforeEach(() => { meta.accounts.set("1234567890", { name: "Acme", currency: "SEK", zone: "Europe/Stockholm", ran: [ran(days(2), "610.2"), ran(days(3), "540.2")] }); meta.tokens.set(TOKEN, ["1234567890"]); });

  it("is connected with a token, read, and ended with or without its amounts", async () => {
    expect(await page()).toContain("Its costs can come every night, with a token that you make at Meta.");
    expect(await ann.run(() => connectMetaAds("s1", "EAABwrong", "never"))).toMatchObject({ ok: false }); expect(await sql("select 1 from frondsight.outside")).toEqual([]);
    expect(await ann.run(() => connectMetaAds("s1", ` ${TOKEN} `, "never"))).toEqual({ ok: true });
    expect(JSON.stringify(await sql("select * from frondsight.outside"))).not.toContain(TOKEN);
    if (!(await sql("select 1 from frondsight.outside where settings->'chosen' = '[\"1234567890\"]'")).length) expect(await ann.run(() => chooseMetaAds("s1", ["1234567890"], false))).toEqual({ ok: true });
    for (let i = 0; i < 6 && !(await saved()).length; i++) await read();
    expect(await saved()).toMatchObject([{ day: days(3), amount: 540.2 }, { day: days(2), amount: 610.2 }]);
    const shown = await page(); expect(shown).toMatch(/Costs until \d+ \w+ \d{4}\./); expect(shown).not.toContain(TOKEN);
    // Costs that somebody wrote down for Instagram are Meta's too, and dearer. They hide neither what comes over the connection nor that nothing comes any more.
    expect(await ann.run(() => addSpend("s1", { from: days(2), to: days(2), channel: "Paid social", source: "instagram", campaign: "by-hand", amount: "9000" }))).toMatchObject({ ok: true }); expect(await page()).toMatch(/SEK 1,150\.40? in the last 30 days, for 1 campaign/);
    await sql("update frondsight.outside set ok_at = now() - interval '5 days', created_at = now() - interval '9 days'"); expect(await page()).toContain("The last costs of Meta came on"); await sql("delete from frondsight.spend where utm_source = 'instagram'");
    expect(await ann.run(() => readMetaAds("s1", ""))).toEqual({ ok: true });
    const ended = await ann.run(() => endMetaAds("s1", true)); expect(ended).toMatchObject({ ok: true, told: expect.any(String) }); expect(await saved()).toEqual([]); expect(await sql("select 1 from frondsight.outside")).toEqual([]);
  });

  it("belongs to admins", async () => {
    for (const act of [() => makeCostKey("s1", "google"), () => connectMetaAds("s1", TOKEN, "never"), () => chooseMetaAds("s1", [], false), () => readMetaAds("s1", ""), () => endMetaAds("s1", true), () => forgetCosts("s1", "google"), () => joinCosts("s1", { kind: "source", says: "a", source: null }, "b"), () => keepCosts("s1", { kind: "source", says: "a", source: null }), () => partCosts("s1", "source a")])
      expect(await vic.run(act as () => Promise<unknown>)).toMatchObject({ ok: false });
    const shown = await page(vic); for (const button of ["Set up", "Make the script", "Connect Meta", "Choose a file"]) expect(shown, button).not.toContain(`>${button}<`);
  });
});

describe("costs that meet no visit", () => {
  it("are joined on a click, and taken apart again", async () => {
    for (let i = 1; i <= 12; i++) await visit(i, "facebook", "spring-sale");
    await ann.run(() => addSpend("s1", { from: days(3), to: days(2), channel: "Paid social", source: "facebook", campaign: "spring_sale_2026", amount: "412" }));
    const { differentNames } = await import("../lib/ads/names.ts"), offer = (await differentNames("s1")).offers[0]; expect(offer).toMatchObject({ kind: "campaign", says: expect.any(String) });
    const shown = await page(); expect(shown).toContain("Costs and visits with different names"); expect(shown).toContain(`It is ${offer.visits[0].name}`); expect(await page(vic)).not.toContain("Costs and visits with different names");
    expect(await ann.run(() => joinCosts("s1", { kind: offer.kind, says: offer.says, source: offer.source }, offer.visits[0].name))).toEqual({ ok: true });
    expect((await saved()).map(({ campaign }) => campaign)).toEqual(["spring-sale"]); expect(await page()).toContain("Joined names");
    const [{ id }] = await sql<{ id: string }>("select id from frondsight.campaigns where by_hand"); expect(await ann.run(() => partCosts("s1", id))).toEqual({ ok: true });
    expect((await saved()).map(({ campaign }) => campaign)).not.toEqual(["spring-sale"]);
    // Whoever says no is not asked again.
    const again = (await differentNames("s1")).offers[0]; if (again) { expect(await ann.run(() => keepCosts("s1", { kind: again.kind, says: again.says, source: again.source }))).toEqual({ ok: true }); expect((await differentNames("s1")).offers).toEqual([]); }
  });
});

describe("costs under a channel that no visit has", () => {
  it("are named before they are saved, with the channel that the visits have", async () => {
    const file = (channel: string, source = "facebook") => `date,channel,source,campaign,amount,currency\n${days(1)},${channel},${source},spring-sale,100,SEK\n${days(2)},Paid social,facebook,spring-sale,100,SEK\n`;
    const notes = async (text: string) => { const seen = await ann.run(() => previewSpend("s1", text, {})); if (!seen.ok) throw new Error(seen.error); return seen.notes; };
    // A site without visits has nothing to compare with.
    expect(await notes(file("Facebook Ads"))).toEqual([]);
    for (let i = 1; i <= 3; i++) await visit(i, "facebook", "spring-sale");
    expect(await notes(file("Facebook Ads"))).toEqual([`None of your latest visits has the channel "Facebook Ads", so its costs stand in a line without visits. Visits from facebook have the channel "Paid social".`]);
    expect(await notes(file("Podcast", "acast"))).toEqual([`None of your latest visits has the channel "Podcast", so its costs stand in a line without visits. Write the channel as your visits have it, or add a channel rule.`]);
    for (const right of ["Paid social", "paid social"]) expect(await notes(file(right)), right).toEqual([]);
    // Visits that are too old say nothing.
    await sql("update frondsight.sessions set started_at = now() - interval '91 days'"); expect(await notes(file("Facebook Ads"))).toEqual([]);
  });
  it("are named in the answer to a program, once something was saved", async () => {
    await visit(1, "facebook", "spring-sale"); const key = await keyFor(), rows = [{ date: days(1), channel: "Facebook Ads", source: "facebook", campaign: "spring-sale", amount: 100 }, { date: days(1), channel: "Podcast", source: "acast", campaign: "two", amount: 5 }, { date: days(1), channel: "Radio", campaign: "three", amount: 0 }];
    expect(await send(key, { rows })).toEqual({ status: 200, saved: expect.any(Number), errors: [], notes: [`None of your latest visits has the channel "Facebook Ads" or "Podcast", so these costs stand in lines without visits. Visits from facebook have the channel "Paid social".`] });
    // The same once more changes nothing, so nobody has to read it again.
    expect(await send(key, { rows })).toEqual({ status: 200, saved: expect.any(Number), errors: [] });
  });
});

describe("a file", () => {
  it("is recognised by its columns, and read once more it changes nothing", async () => {
    const file = `Campaign name\tCampaign ID\tDay\tAmount spent (SEK)\tImpressions\tLink clicks\nSpring launch\t120212345678900123\t${days(2)}\t610.20\t4100\t120\nSpring launch\t120212345678900123\t${days(1)}\t540.20\t3900\t99\n`;
    const seen = await ann.run(() => previewSpend("s1", file, {})); expect(seen).toMatchObject({ ok: true, platform: "Meta (Facebook, Instagram)", count: 2, total: 1150.4 });
    for (let i = 0; i < 2; i++) { expect(await ann.run(() => importSpend("s1", file, {}))).toMatchObject({ ok: true, saved: 2 }); expect((await saved()).map(({ amount }) => amount)).toEqual([610.2, 540.2]); }
    expect(await ann.run(() => previewSpend("s1", "", {}))).toMatchObject({ ok: true, count: 0 });
  });
});
