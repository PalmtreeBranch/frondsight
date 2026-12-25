import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn } from "./signed-in.ts";
import { makeBotKey, saveBots } from "../app/actions/bots.ts";
import BotsPage from "../app/[site]/bots/page.tsx";
import Settings from "../app/[site]/settings/page.tsx";
import { GET as stateOf } from "../app/api/app/[site]/bots/route.ts";
import { POST as crawls } from "../app/api/v1/crawls/route.ts";
import { POST as events } from "../app/api/v1/events/route.ts";
import { POST as erase } from "../app/api/v1/erase/route.ts";
import { siteForKey } from "../lib/auth/keys.ts";
import { written } from "../lib/bots/count.ts";
import { botSettings } from "../lib/bots/settings.ts";
import { changeByName, runChange } from "../lib/reports/changes.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

beforeEach(reset);
afterAll(stop);
const words = (page: unknown) => String(page).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const start = async () => { const site = await makeSite("s1"); await sql("update frondsight.sites set hostnames = '{example.com}' where id = 's1'"); forgetSite("s1"); return { ann: await signedIn(await makeMember("ann@example.com", "admin", site.workspace_id)), vic: await signedIn(await makeMember("vic@example.com", "viewer", site.workspace_id)) }; };
const post = (path: string, key: string, body: string) => new Request(`https://stats.example.com/api/v1/${path}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body });
const came = (bot: string, path: string, hits: number, { ago = 2, proof = "list", status = 200 } = {}) => insert("crawls", { site_id: "s1", hour: new Date(Math.floor(Date.now() / 3_600_000 - ago) * 3_600_000), bot, proof, path, status, hits });

describe("the page Bots", () => {
  it("says how to connect it, and shows whoever may do that where", async () => {
    const { ann, vic } = await start(), page = String(await ann.show(BotsPage, { site: "s1" })); expect(page).toContain("See which assistants read your site"); expect(page).toMatch(/"\/s1\/settings\?(range=30d&amp;)?tab=bots"/);
    const other = String(await vic.show(BotsPage, { site: "s1" })); expect(other).toContain("See which assistants read your site"); expect(other).not.toContain("tab=bots");
  });
  it("shows who came, for what, what they read and what they missed, and leaves out what only claimed to be a bot", async () => {
    const { ann } = await start(); await came("chatgpt-user", "/pricing", 40); await came("gptbot", "/", 20); await came("gptbot", "/llms.txt", 5, { status: 404 }); await came("googlebot", "/blog/one", 30); await came("ccbot", "/", 1_000, { proof: "failed" }); await came("gptbot", "/pricing", 10, { ago: 24 * 40 });
    const all = words(await ann.show(BotsPage, { site: "s1" }));
    expect(all).toMatch(/Pages fetched 95 /); expect(all).toMatch(/Answers 40 /); expect(all).toMatch(/Training 25 /); expect(all).toMatch(/OpenAI .* 65 /); expect(all).toContain("1,000 more said they were a bot and could not be confirmed. Show them"); expect(all).not.toContain("Common Crawl");
    expect(all).toMatch(/Not found .* \/llms\.txt 5 \/llms\.txt is a short list/); expect(all).toMatch(/robots\.txt Nobody asked for it 0/);
    expect(words(await ann.show(BotsPage, { site: "s1" }, { unconfirmed: "1" }))).toMatch(/Pages fetched 1,095 .*This counts 1,000 that said they were a bot/);
    const answers = words(await ann.show(BotsPage, { site: "s1" }, { class: "answer" })); expect(answers).toMatch(/Pages fetched 40 /); expect(answers).toContain("A person asked"); expect(answers).not.toContain("/blog/one");
    // A company and a purpose together: only what is both, and nothing when there is no such bot.
    expect(words(await ann.show(BotsPage, { site: "s1" }, { class: "training", bot: "company:openai" }))).toMatch(/Only OpenAI \. Show all .*Pages fetched 25 /);
    expect(words(await ann.show(BotsPage, { site: "s1" }, { class: "answer", bot: "googlebot" }))).toContain("No Googlebot came in this period.");
    expect(words(await ann.show(BotsPage, { site: "s1" }, { q: "/blog/*" }))).toMatch(/\/blog\/one 30/); expect(words(await ann.show(BotsPage, { site: "s1" }, { q: "/none%" }))).toContain("No bot asked for “/none%” in this period.");
    for (const query of [{ class: "constructor" }, { bot: "x" }, { bot: ["gptbot", "ccbot"] }, { p: "99" }, { q: ["a"] }] as Record<string, string>[]) expect(words(await ann.show(BotsPage, { site: "s1" }, query)), JSON.stringify(query)).toMatch(/Pages fetched 95 /);
  });
  it("names pages that no assistant has read, once a connection is a week old", async () => {
    const { ann } = await start(); await came("chatgpt-user", "/read", 3); await insert("events", { site_id: "s1", name: "$pageview", source: "browser", path: "/unread", ts: new Date(Date.now() - 7_200_000) });
    expect(words(await ann.show(BotsPage, { site: "s1" }))).not.toContain("Never read"); await came("ccbot", "/old", 1, { ago: 24 * 9 }); expect(words(await ann.show(BotsPage, { site: "s1" }))).toMatch(/Never read by search or answers .* \/unread 1/);
  });
  it("shows whole hours when somebody asks for less, and says so", async () => {
    const { ann } = await start(), now = new Date(), hour = (back: number) => new Date(Math.floor(now.getTime() / 3_600_000 - back) * 3_600_000).toISOString(); await came("gptbot", "/", 20, { ago: 3 }); await came("gptbot", "/", 7, { ago: 4 });
    const at = (minutes: number) => new Date(Date.parse(hour(3)) + minutes * 60_000).toISOString(), some = words(await ann.show(BotsPage, { site: "s1" }, { from: at(20), to: at(40) })); expect(some).toMatch(/Bots are counted by the hour, so this is \d{4}-\d{2}-\d{2}, \d{2}:00 to .*\d{2}:00 \./); expect(some).toMatch(/Pages fetched 20 /);
    expect(words(await ann.show(BotsPage, { site: "s1" }, { from: hour(4), to: hour(2) }))).not.toContain("counted by the hour"); expect(words(await ann.show(BotsPage, { site: "s1" }, { range: "30m" }))).toContain("counted by the hour");
    const site = (await siteById("s1"))!; expect(await reportByName("get_bots")!.run(site, { from: at(20), to: at(40) })).toMatchObject({ totals: { fetches: 20 }, period: { from: hour(3), to: hour(2) } });
  });
  it("answers the same for Claude", async () => {
    await start(); await came("chatgpt-user", "/pricing", 40); await came("gptbot", "/llms.txt", 5, { status: 404 }); await came("ccbot", "/", 7, { proof: "failed" }); const site = (await siteById("s1"))!, ask = (name: string, args = {}) => reportByName(name)!.run(site, args) as Promise<any>;
    expect(await ask("get_bots")).toMatchObject({ connected: true, unconfirmed: 7, totals: { fetches: 45 }, companies: [{ company: "OpenAI", fetches: 45, bots: [{ id: "chatgpt-user", class: "answer" }, { id: "gptbot", shareWithError: 1 }] }] });
    expect(await ask("get_bots", { bot: "company:openai", class: "training" })).toMatchObject({ totals: { fetches: 5 } }); expect(await ask("get_bots", { unconfirmed: true })).toMatchObject({ totals: { fetches: 52 }, unconfirmed: 0 }); await expect(ask("get_bots", { bot: "nobody" })).rejects.toThrow("There is no bot or company by that name");
    expect(await ask("get_bot_pages", { missing: true })).toMatchObject({ pagesInAll: 1, pages: [{ path: "/llms.txt", fetches: 5, bots: ["GPTBot"], answers: [{ status: 404, fetches: 5 }] }] });
  });
  it("draws the ticked companies, bots and pages, and leaves out what is none", async () => {
    const { ann } = await start(); await came("chatgpt-user", "/pricing", 40); await came("gptbot", "/llms.txt", 5); await came("ccbot", "/pricing", 7);
    const lines = async (query: Record<string, string | string[]>) => words(await ann.show(BotsPage, { site: "s1" }, query));
    expect(await lines({})).toContain("Tick up to 8 pages"); expect(await lines({ line: ["company:openai", "ccbot"] })).toContain("Take the lines away");
    expect(await lines({ line: ["class:answer", "constructor", ""] })).toContain("Tick up to 8 companies"); expect(await lines({ read: "/pricing" })).toContain("/pricing over time");
    const site = (await siteById("s1"))!, { followed } = await import("../lib/query/bots.ts"), { resolveRange } = await import("../lib/query/range.ts"), sums = (await followed(site, resolveRange({ range: "7d" }, site.timezone), {}, ["ccbot", "company:openai", "gptbot"])).lines.map(({ id, values }) => [id, values.reduce((a, b) => a + b, 0)]);
    expect(sums).toEqual([["ccbot", 7], ["company:openai", 45], ["gptbot", 5]]);
  });
  it("draws no empty line for a ticked bot that does not come for the chosen purpose, and gives its place to another", async () => {
    const { ann } = await start(); await came("chatgpt-user", "/pricing", 40); await came("gptbot", "/a", 5); await came("ccbot", "/pricing", 7);
    const legend = async (query: Record<string, string | string[]>) => { const page = words(await ann.show(BotsPage, { site: "s1" }, query)); return page.slice(page.search(/Pages fetched (over|by)/), page.indexOf("Who read them")); };
    const line = ["company:openai", "chatgpt-user", "gptbot", "company:google"]; for (const name of ["OpenAI", "ChatGPT-User", "GPTBot", "Google"]) expect(await legend({ line })).toContain(name);
    // One bot of OpenAI trains, so the row is that of the bot, and the company has none that somebody could untick.
    const training = await legend({ line, class: "training" }); expect(training).toMatch(/^Pages fetched by GPTBot /); for (const name of ["OpenAI", "ChatGPT-User", "Googlebot"]) expect(training).not.toContain(name);
    expect(await legend({ line: ["chatgpt-user"], class: "training" })).toMatch(/Tick up to 8 .*OpenAI .*Common Crawl/);
  });
  it("gives programs the fetches over time, for a page too, and goes on in a long list", async () => {
    await start(); await came("chatgpt-user", "/pricing", 40, { ago: 2 }); await came("gptbot", "/a", 5, { ago: 30 }); await came("ccbot", "/b", 3, { ago: 30 }); const site = (await siteById("s1"))!, ask = (name: string, args = {}) => reportByName(name)!.run(site, args) as Promise<any>;
    const all = await ask("get_bots", { range: "7d" }), sum = (series: any[], key: string) => series.reduce((sum, point) => sum + point[key], 0);
    expect(all.per).toBe("day"); expect(all.series).toHaveLength(7); expect(["fetches", "answer", "search", "training", "other"].map(key => sum(all.series, key))).toEqual([48, 40, 0, 8, 0]);
    expect((await ask("get_bots", { range: "30d", per: "week", page: "/a" })).series.reduce((sum: number, point: any) => sum + point.fetches, 0)).toBe(5); expect((await ask("get_bots", { range: "24h", per: "hour" })).series.length).toBeGreaterThan(20);
    const seen: string[] = []; for (let after: string | null | undefined; after !== null;) { const some: any = await ask("get_bot_pages", { limit: 1, ...(after ? { after } : {}) }); expect(some.pages).toHaveLength(1); seen.push(some.pages[0].path); after = some.next; }
    expect(seen).toEqual(["/pricing", "/a", "/b"]); await expect(ask("get_bot_pages", { after: "x" })).rejects.toThrow("value of next");
  });
  it("lets a program change what is counted, by the whole list, and try it first", async () => {
    await start(); const change = async (args: object) => runChange(changeByName("save_bots")!, (await siteById("s1"))!, args as Record<string, unknown>, { kind: "key", id: "k", name: "Build" }) as Promise<any>;
    expect(await change({ off: ["class:training", " GPTBot"], dry: true })).toMatchObject({ dry: true, settings: { off: ["class:training", "gptbot"] } }); expect(botSettings((await siteById("s1"))!).off).toEqual([]);
    expect((await change({ off: ["class:training"], proven: true })).settings).toEqual({ off: ["class:training"], proven: true, hidden: false, unseen: [] }); expect((await change({ off: [] })).countedAgain).toHaveLength(1);
    for (const [wrong, why] of [[{ off: ["nobody"] }, "No bot, company or purpose"], [{ off: "gptbot" }, "must be a list"], [{ hidden: "yes" }, "true or false"], [{}, "at least one"]] as const) await expect(change(wrong)).rejects.toThrow(why);
  });
});

describe("the settings for bots", () => {
  it("make a key that tells about bots and opens nothing else", async () => {
    const { ann } = await start(), made = await ann.run(() => makeBotKey("s1")) as { ok: true; key: string }, { key } = made; expect(key).toMatch(/^fs_write_/);
    expect(await siteForKey(new Headers({ authorization: `Bearer ${key}` }), "write")).toBeUndefined();
    expect((await events(post("events", key, JSON.stringify({ event: "x", userId: "u" })))).status).toBe(403); expect((await erase(post("erase", key, JSON.stringify({ accountId: "a" })))).status).toBe(403);
    const log = JSON.stringify({ url: "https://example.com/pricing", method: "GET", status: 200, ua: "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)", ip: "203.0.113.9", time: new Date().toISOString() });
    const answer = await ann.run(() => crawls(post("crawls?site=https://example.com", key, log))) as Response; expect([answer.status, await answer.json()]).toMatchObject([200, { visits: 1 }]); await written(true);
    const state = await (await ann.ask(stateOf, "/api/app/s1/bots", { site: "s1" })).json(); expect(state).toMatchObject({ latest: [{ name: "GPTBot", proof: "failed", path: "/pricing" }], heard: { visits: 1 } }); expect(JSON.stringify(state)).not.toContain("203.0.113.9");
    expect(words(await ann.show(Settings, { site: "s1" }, { tab: "api" }))).toContain("Bots only");
  });
  it("show every way with its steps, and keep what is left out", async () => {
    const { ann, vic } = await start(), page = words(await ann.show(Settings, { site: "s1" }, { tab: "bots" })); for (const text of ["See which bots read your site", "What is counted", "Cloudflare", "Make a key", "Create a Logpush job", "curl -A"]) expect(page).toContain(text);
    expect(await ann.run(() => saveBots("s1", { off: ["kind:seo", "company:openai", "nonsense"], hidden: true }))).toEqual({ ok: true }); expect(botSettings((await siteById("s1"))!)).toEqual({ off: ["company:openai", "kind:seo"], proven: false, hidden: true, unseen: [] });
    expect(await ann.run(() => saveBots("s1", { proven: "yes", off: "all" } as never))).toEqual({ ok: true }); expect(botSettings((await siteById("s1"))!)).toEqual({ off: ["company:openai", "kind:seo"], proven: false, hidden: true, unseen: [] });
    expect(await vic.run(() => saveBots("s1", { off: [] }))).toMatchObject({ ok: false }); expect(words(await ann.show(Settings, { site: "s1" }, { tab: "bots" }))).toMatch(/OpenAI \d+ bots, not counted Count again SEO tools \d+ bots, not counted Count again/);
  });
  it("leave out or hide a single bot, and the page says what is hidden and shows it when asked", async () => {
    const { ann, vic } = await start(), show = async (query = {}) => words(await ann.show(BotsPage, { site: "s1" }, query)); await came("chatgpt-user", "/pricing", 40); await came("gptbot", "/", 20); await came("ccbot", "/", 5);
    expect(await ann.run(() => saveBots("s1", { off: ["oai-searchbot"], unseen: ["gptbot", "nonsense"] }))).toEqual({ ok: true }); expect(botSettings((await siteById("s1"))!)).toMatchObject({ off: ["oai-searchbot"], unseen: ["gptbot"], hidden: false });
    expect(words(await ann.show(Settings, { site: "s1" }, { tab: "bots" }))).toMatch(/OAI-SearchBot OpenAI, not counted Count again .*What the page shows .*GPTBot OpenAI, not shown Show again/);
    expect(await vic.run(() => saveBots("s1", { unseen: [] }))).toMatchObject({ ok: false });
    const page = await show(); expect(page).toMatch(/Pages fetched 45 /); expect(page).toMatch(/Training 5 /); expect(page).toContain("Hidden here, and counted all the same: GPTBot. Show what is hidden"); expect(page).not.toMatch(/GPTBot .*What they read/);
    // Asked for by the link, or by its own name, it is there.
    const all = await show({ hidden: "1" }); expect(all).toMatch(/Pages fetched 65 /); expect(all).toContain("This also shows what is hidden here otherwise: GPTBot. Hide it again");
    const alone = await show({ bot: "gptbot" }); expect(alone).toMatch(/Only GPTBot \. Show all .*Pages fetched 20 /); expect(alone).not.toContain("Hidden here"); expect(await show({ class: "training" })).toMatch(/Pages fetched 5 /);
    // Whoever asks from outside gets everything, and hears why the page says less.
    const ask = async () => reportByName("get_bots")!.run((await siteById("s1"))!, {}); expect(await ask()).toMatchObject({ totals: { fetches: 65 }, hiddenOnPage: ["GPTBot"] });
    expect(await ann.run(() => saveBots("s1", { unseen: ["class:answer", "company:google", "company:openai", "kind:seo", "gptbot"] }))).toEqual({ ok: true }); expect(await show()).toMatch(/Hidden here, and counted all the same: Answers, Google, OpenAI and 2 more\. Show what is hidden/);
    expect(await ann.run(() => saveBots("s1", { unseen: [] }))).toEqual({ ok: true }); expect(await show()).not.toContain("Hidden here"); expect(await ask()).not.toHaveProperty("hiddenOnPage");
  });
  it("say on a service how much of the month's room went to this site", async () => {
    const off = hostedOn(); try {
      const workspace = await workspaceIn("active"), one = await makeSite("s1", { workspace_id: workspace }), other = await makeSite("s2", { workspace_id: workspace }), ann = await signedIn(await makeMember("ann@example.com", "admin", workspace)), show = async () => words(await ann.show(Settings, { site: one.id }, { tab: "bots" }));
      expect(await show()).not.toContain("visits of bots this month"); expect(await show()).toContain("It takes no room in the month."); expect(await show()).toContain("and takes its room in the month.");
      const hour = new Date(Math.max(Date.now() - 60_000, Date.parse(`${new Date().toISOString().slice(0, 7)}-01T00:00:00Z`))); hour.setUTCMinutes(0, 0, 0); await insert("usage", { workspace_id: workspace, day: hour.toISOString().slice(0, 10), bots: 1_200 });
      await insert("crawls", { site_id: one.id, hour, bot: "gptbot", proof: "list", path: "/", status: 200, hits: 1_200 }); expect(await show()).toMatch(/ 1,200 of [\d,]+ visits of bots this month, beside the events of your plan\. It begins again on 1 /);
      await sql("update frondsight.crawls set hits = 900"); await insert("crawls", { site_id: other.id, hour, bot: "gptbot", proof: "list", path: "/", status: 200, hits: 300 }); expect(await show()).toMatch(/ 1,200 of [\d,]+ visits of bots this month, beside the events of your plan, and 900 of them on this site\. It begins again on 1 /);
    } finally { off(); }
  });
});
