import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { saveRule } from "../lib/alerts/save.ts";
import { isJump, lookAtTraffic, sayJump, trafficNow, type Seen } from "../lib/alerts/traffic.ts";
import { runChores } from "../lib/chores/run.ts";
import { traffic } from "../lib/chores/traffic.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, off = () => {};
beforeAll(async () => { chats = await openChats(); });
beforeEach(async () => { off(); off = () => {}; await reset(); vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); holder.__frondsightOutside = { instead: to => chats.instead(to) }; });
afterAll(async () => { off(); vi.unstubAllEnvs(); delete holder.__frondsightOutside; await chats.close(); await stop(); });

const HOUR = 3_600_000, DAY = 24 * HOUR, quiet = async () => {};
/** A Wednesday at noon in winter, so eight weeks back are all winter as well. */
const NOON = new Date("2026-02-25T12:00:00Z"), before = (hours: number, from = NOON) => new Date(from.getTime() - hours * HOUR);
async function shop(extra = {}, config: object = { jump: true, stop: true }) { const slack = chats.slack(), site = await makeSite("s1", { name: "Shop", timezone: "UTC", slack_webhook_enc: encrypt(slack.url), ...extra }); await saveRule(site, { kind: "traffic", config }); forgetSite("s1"); return { site: (await siteById("s1", true))!, slack }; }
let n = 0;
/** So many visitors who all came at one moment. */
const come = (at: Date, count: number, over: Record<string, unknown> = {}, site = "s1") => sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, entry_path, exit_path, channel, referrer_host, utm_source) select gen_random_uuid(), $1, $2 || i, $3, $4, $5, $5, $6, $7, $8 from generate_series(1, $9::int) i`,
  [site, `v${++n}_`, at, over.last_at ?? at, over.page ?? "/", over.channel ?? "Direct", over.referrer ?? null, over.source ?? null, count]);
/** The same visitors at this hour in each of the last weeks. */
const weekly = async (count: number, weeks = 8, from = NOON) => { for (let week = 1; week <= weeks; week++) await come(before(week * 7 * 24 + 0.5, from), count); };
const look = async (site: Site, seen: Seen = {}, now = NOON) => { const next = await lookAtTraffic(site, seen, now); await sql("update frondsight.sent set at = now(), try_at = now() where try_at is not null"); await sendDue(quiet); return next; };

describe("what is usual at this time", () => {
  it("is what the same hour of the same weekday had, or of the last days on a younger site, and nothing on a new one", async () => {
    const { site } = await shop(); expect(await trafficNow(site, NOON)).toEqual({ hour: 0, usual: null, two: 0, usually: null, fewest: null });
    await come(before(24.5), 9); await come(before(26), 1); expect((await trafficNow(site, NOON)).usual).toBeNull();
    await come(before(48.5), 11); await come(before(50.5), 1); expect(await trafficNow(site, NOON)).toMatchObject({ usual: 10, usually: null });
    for (let day = 3; day <= 7; day++) await come(before(24 * day + 0.5), 20); await come(before(24 * 7 + 3), 1); expect(await trafficNow(site, NOON)).toMatchObject({ usual: 20, usually: 20, fewest: 9 });
    for (let week = 2; week <= 5; week++) await come(before(week * 168 + 0.5), 50); await come(before(168 * 5 + 3), 1); await come(before(0.5), 7); expect(await trafficNow(site, NOON)).toMatchObject({ hour: 7, usual: 50, two: 7, usually: 50, fewest: 20 });
  });
  it("goes by the clock of the site, also in the weeks after it was changed", async () => {
    const site = await makeSite("s1", { timezone: "Europe/Stockholm" }), now = new Date("2026-04-15T10:00:00Z");
    // Noon in Stockholm is ten in summer and eleven in winter.
    for (let week = 1; week <= 8; week++) await come(new Date(now.getTime() - week * 7 * DAY - HOUR / 2 + (now.getTime() - week * 7 * DAY < Date.parse("2026-03-29T01:00:00Z") ? HOUR : 0)), 30);
    await come(new Date(now.getTime() - 9 * 7 * DAY), 1); expect(await trafficNow(site, now)).toMatchObject({ usual: 30, fewest: 30 });
  });
});

describe("many more visitors than usual", () => {
  it("is told with where they came from, and not again within twelve hours", async () => {
    const { site, slack } = await shop(); await weekly(12); await come(before(0.4), 60, { referrer: "news.ycombinator.com", channel: "Referral", page: "/launch" }); await come(before(0.3), 5, { channel: "Direct" });
    const seen = await look(site); expect(slack.seen.map(message => message.text)).toEqual(["65 visitors in the last hour, usually 12\nMost came from Hacker News (60). Most of them began on /launch (60).\nOpen it in FrondSight"]); expect(slack.seen[0].links).toEqual(["https://stats.example.com/s1/live"]);
    const later = (hours: number) => new Date(NOON.getTime() + hours * HOUR); await come(later(4.9), 90); expect(isJump(await trafficNow(site, later(5)))).toBe(true); const next = await look(site, seen, later(5)); expect(slack.seen).toHaveLength(1);
    await come(later(12.9), 90); await look(site, next, later(13)); expect(slack.seen).toHaveLength(2);
  });
  it("is nothing on a small site, nothing where it is always so, and nothing where nobody knows yet", async () => {
    const jump = (hour: number, usual: number | null) => isJump({ hour, usual, two: hour, usually: null, fewest: null }); expect([jump(49, 0), jump(50, 0), jump(50, 17), jump(51, 17), jump(500, 300), jump(5_000, null)]).toEqual([false, true, false, true, false, false]);
  });
  it("only says what holds: the largest part is not most of them", () => {
    const say = (source: [string, number], page?: [string, number]) => sayJump({ id: "s1", timezone: "UTC" }, { id: "r", name: "Rule" }, { hour: 100, usual: 0 }, { source, page }).words; expect(say(["Google", 40], ["/", 50])).toMatchObject({ subject: "100 visitors in the last hour, usually none", body: "The largest part came from Google (40)." }); expect(say(["Direct", 51], ["/a", 51])!.body).toBe("Most came directly (51). Most of them began on /a (51).");
  });
  it("waits for an alert that asks for it", async () => {
    const { site, slack } = await shop({}, { stop: true }); await weekly(12); await come(before(0.5), 80); const seen = await look(site); expect(slack.seen).toEqual([]); expect(seen.jumped).toBeUndefined();
    await saveRule(site, { kind: "traffic", config: { jump: true } }); await look(site, seen); expect(slack.seen).toHaveLength(1);
  });
});

describe("nobody at all", () => {
  it("is told once for each silence, with when the last one came", async () => {
    const { site, slack } = await shop(); await weekly(15); await come(before(2.5), 3); let seen = await look(site);
    expect(slack.seen.map(message => message.text)).toEqual(["Nobody has come since 09:30\nAt this time there are usually 15 visitors in two hours. See whether the script is still on your pages.\nOpen it in FrondSight"]); expect(slack.seen[0].links).toEqual(["https://stats.example.com/s1/settings?tab=install"]);
    seen = await look(site, seen, new Date(NOON.getTime() + 600_000)); expect(slack.seen).toHaveLength(1);
    // Somebody came, so the next silence is a new one.
    const next = new Date(NOON.getTime() + 7 * DAY); await come(before(1, next), 2); seen = await look(site, { ...seen, looked: undefined, up: undefined }, next); expect(seen.silent).toBeUndefined(); expect(slack.seen).toHaveLength(1);
  });
  it("is nothing at an hour that is sometimes quiet, or while somebody still reads", async () => {
    const { site, slack } = await shop(); await weekly(15, 7); await come(before(3), 1); await come(before(8 * 168 + 3), 1); await come(before(8 * 168 + 0.5), 9); expect(await trafficNow(site, NOON)).toMatchObject({ two: 0, usually: 15, fewest: 9 }); await look(site); expect(slack.seen).toEqual([]);
    await sql("delete from frondsight.sessions"); await weekly(15); await come(before(5), 1, { last_at: before(1) }); await look(site); expect(slack.seen).toEqual([]);
  });
  it("is not blamed on the site when this install was away, turned visits away or hears nothing at all", async () => {
    const { site, slack } = await shop(); await weekly(15); await come(before(3), 1); const looked = (hours: number) => before(hours).toISOString();
    // Away for three hours: nobody can say who came. Two hours after that it can be said again.
    const woke = await look(site, { looked: looked(3) }); expect(woke.up).toBe(NOON.toISOString()); expect(slack.seen).toEqual([]); await look(site, { looked: looked(0.2), up: looked(1) }); expect(slack.seen).toEqual([]);
    // Another site had visitors at this time yesterday, and has none now either.
    const other = await makeSite("s2", { workspace_id: site.workspace_id }); await come(before(25), 1, {}, other.id); await look(site, { looked: looked(0.2) }); expect(slack.seen).toEqual([]);
    await come(before(0.5), 1, {}, other.id); await look(site, { looked: looked(0.2), up: looked(3) }); expect(slack.seen).toHaveLength(1);
  });
  it("is not told while visits are turned away for the room of the month", async () => {
    off = hostedOn(); const { site, slack } = await shop({ workspace_id: await workspaceIn("active") }), now = new Date(Math.floor(Date.now() / HOUR) * HOUR); await weekly(15, 8, now); await come(before(3, now), 1);
    const usage = { workspace_id: site.workspace_id, day: now.toISOString().slice(0, 10), events: 5 }; await insert("usage", { ...usage, refused: 3 }); await look(site, {}, now); expect(slack.seen).toEqual([]); await sql("update frondsight.usage set refused = 0"); await look(site, {}, now); expect(slack.seen).toHaveLength(1);
  });
});

describe("the look every ten minutes", () => {
  it("is for the sites that want to hear of it, and only while their workspace is open", async () => {
    const { slack } = await shop(), now = new Date(), run = () => runChores("quick", { chores: [traffic], fresh: true }); await makeSite("s2"); await weekly(12, 8, now); await come(before(0.4, now), 80);
    await run(); await sql("update frondsight.chores set next_at = now()"); expect(await run()).toBe(1); const [{ state }] = await sql("select state from frondsight.chores where id = 'traffic' and site_id = 's1'"); expect(state).toMatchObject({ looked: expect.any(String), jumped: expect.any(String) }); await sendDue(quiet); expect(slack.seen).toHaveLength(1);
    off = hostedOn(); const ended = await makeSite("s3", { workspace_id: await workspaceIn("ended", { ended_at: inDays(-2) }) }); expect(await lookAtTraffic(ended, { jumped: "2020-01-01T00:00:00Z" }, now)).toEqual({});
  });
});
