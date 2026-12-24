import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn } from "./signed-in.ts";
import { from, hostedOn, insert, makeSite, reset, sql, stop, UA, workspaceIn } from "./helpers.ts";
import { shield as chore } from "../lib/chores/shield.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { takeList } from "../lib/ingest/batch.ts";
import { takeHit } from "../lib/ingest/record.ts";
import { GROUP, goesOn, hourOfWeek, LEAST, opened, rushFrom, setShield, shieldNow, sayShield, shieldOn, UNKNOWN, usualOf, wentOn } from "../lib/ingest/shield.ts";
import { skippedWritten } from "../lib/ingest/skipped.ts";
import { written } from "../lib/usage/meter.ts";
import { POST } from "../app/api/e/route.ts";
import { POST as passOn } from "../app/p/[key]/e/route.ts";
import { pathKey } from "../lib/through/path.ts";

afterAll(stop);
beforeEach(async () => { await reset(); for (const name of ["Skipped", "Shield", "Sites"]) delete (globalThis as Record<string, unknown>)[`__frondsight${name}`]; });
const MINUTE = 60_000, hit = (over: object = {}) => JSON.stringify({ s: "s1", n: "$pageview", u: "https://example.com/pricing", w: 1200, ...over });
const headers = (ip = "1.2.3.4", over: Record<string, string> = {}) => { const all = from(ip); all.set("accept-language", "en"); for (const [name, value] of Object.entries(over)) all.set(name, value); return all; };
const visits = async () => (await sql<{ n: number }>("select count(*)::int as n from frondsight.sessions"))[0].n;
const held = async () => { await skippedWritten(); return Number((await sql<{ hits: string }>("select hits from frondsight.skipped where why = 'rush'"))[0]?.hits ?? 0); };
const usual = (n: number) => new Array<number>(168).fill(n);

describe("while it is on", () => {
  beforeEach(async () => { await makeSite("s1"); await setShield("s1", "on"); });

  it("a page is asked for once more, and counts when somebody has looked at it", async () => {
    for (let i = 0; i < 3; i++) expect(await takeHit(hit(), headers())).toBe("again");
    expect(await visits()).toBe(0); expect(await held()).toBe(3);
    expect(await takeHit(hit({ g: 1 }), headers())).toBe("ok"); expect(await visits()).toBe(1); expect(await held()).toBe(2);
    // Later messages of the page say by themselves that somebody has looked.
    expect(await takeHit(hit({ g: 2, n: "signup_clicked" }), headers())).toBe("ok"); expect(await visits()).toBe(1); expect(await held()).toBe(2);
    expect((await sql("select name from frondsight.events order by id")).map(row => row.name)).toEqual(["$pageview", "signup_clicked"]);
  });
  it("is answered with a status alone, as the script expects it", async () => {
    const person = await signedIn(), request = (body: string) => new Request("http://localhost/api/e", { method: "POST", body, headers: headers() }), answer = await person.run(() => POST(request(hit())));
    expect(answer.status).toBe(205); expect(answer.headers.get("x-frondsight-why")).toBeNull(); expect((await person.run(() => POST(request(hit({ g: 1 }))))).status).toBe(202);
  });
  it.each([["no language", { g: 1 }, { "accept-language": "" }], ["no window", { g: 1, w: 0 }, {}], ["a window that no screen has", { g: 2, w: 30_000 }, {}]])("a visit with %s is not counted", async (_, over, head) => {
    expect(await takeHit(hit(over), headers("1.2.3.4", head))).toBe("ok"); expect(await visits()).toBe(0);
  });
  it("one address begins so many visits and no more, and the ones it has go on", async () => {
    const say = (i: number, over = {}) => takeHit(hit({ g: 1, vid: `visitor-number-${String(i).padStart(4, "0")}`, ...over }), headers("9.9.9.9"));
    for (let i = 0; i < GROUP + 5; i++) expect(await say(i)).toBe("ok");
    expect(await visits()).toBe(GROUP); await say(0, { u: "https://example.com/team" }); expect(await sql("select pageviews from frondsight.sessions where pageviews = 2")).toHaveLength(1);
    expect(await takeHit(hit({ g: 1 }), headers("9.9.9.8"))).toBe("ok"); expect(await visits()).toBe(GROUP + 1);
  });
  it("a visit that the server of a customer passes on counts, although it says no language and perhaps no address", async () => {
    const key = pathKey("s1"), send = (over: object, address: Record<string, string>) => passOn(new Request("http://localhost/p", { method: "POST", body: hit(over), headers: { "user-agent": UA, "x-forwarded-for": "198.51.100.1", ...address } }), { params: Promise.resolve({ key }) });
    const person = await signedIn(); person.finishes = false; const said = async (over: object, address: Record<string, string> = {}) => (await person.run(() => send(over, address))).status;
    expect(await said({}, { "x-frondsight-address": "203.0.113.7" })).toBe(205); expect(await visits()).toBe(0); expect(await said({ g: 1 }, { "x-frondsight-address": "203.0.113.7" })).toBe(202); expect(await visits()).toBe(1);
    for (let i = 0; i < GROUP + 5; i++) expect(await said({ g: 1, vid: `visitor-number-${String(i).padStart(4, "0")}` })).toBe(202);
    expect(await visits()).toBe(GROUP + 6); expect(await said({ g: 1, w: 0, vid: "visitor-number-9999" })).toBe(202); expect(await visits()).toBe(GROUP + 6);
  });
  it("an app is asked for nothing", async () => {
    const list = JSON.stringify([{ s: "s1", n: "$pageview", u: "app://com.example.shop/home", vid: "0123456789abcdef0123", k: "key-00000001" }]);
    expect((await takeList(list, from("1.2.3.4", "okhttp/4.12.0"))).answers).toEqual([{ answer: "ok" }]); expect(await visits()).toBe(1);
  });
  it("a bot stays a bot, and what the site leaves out stays left out", async () => {
    await sql("update frondsight.sites set left_out = $1", [{ paths: ["/admin"] }]); forgetSite("s1");
    expect(await takeHit(hit(), headers("1.2.3.4", { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" }))).toBe("bot"); expect(await takeHit(hit({ u: "https://example.com/admin" }), headers())).toBe("ok"); expect(await held()).toBe(0);
  });
  it("made-up visits take nothing of the plan and no turn of the real ones", async () => {
    const off = hostedOn();
    try {
      const workspace = await workspaceIn("active" as never); await makeSite("s2", { workspace_id: workspace, shield: "on" }); await takeHit(hit({ s: "s2", g: 1 }), headers());
      const all = await Promise.all(Array.from({ length: 15_000 }, (_, i) => takeHit(hit({ s: "s2" }), headers(`7.${i >> 16}.${(i >> 8) & 255}.${i & 255}`))));
      expect(new Set(all)).toEqual(new Set(["again"])); expect(await takeHit(hit({ s: "s2", g: 1 }), headers("8.8.8.8"))).toBe("ok");
      await written(true); expect(await sql("select sum(events)::int as events, sum(slowed)::int as slowed from frondsight.usage where workspace_id = $1", [workspace])).toEqual([{ events: 2, slowed: 0 }]);
    } finally { off(); }
  });
});

describe("a rush", () => {
  const site = { id: "s1", usual: usual(2), shield: "auto" as const, shield_until: null }, start = Date.UTC(2026, 0, 5, 12);
  /** So many visits a minute, for some minutes. True as soon as it is noticed. */
  const come = (one: Parameters<typeof opened>[0], perMinute: number, minutes: number, { source = (_: number): string => "", stays = 0 } = {}) => {
    for (let i = 0; i < perMinute * minutes; i++) { const at = new Date(start + i * MINUTE / perMinute); if (opened(one, `v${i}`, source(i), at)) return true; if (i % 100 < stays) wentOn(one.id, `v${i}`); }
    return false;
  };
  it("is noticed when far more visits begin than usual, from one place, and nobody stays", () => expect(come(site, 200, 10)).toBe(true));
  it("is none when people read, as on the day of a launch", () => expect(come(site, 200, 10, { source: () => "news.example", stays: 40 })).toBe(false));
  it("is none when they come from many places", () => expect(come(site, 200, 10, { source: i => `site-${i % 3}` })).toBe(false));
  it("is none when so many come at this hour of every week", () => expect(come({ ...site, usual: usual(400) }, 200, 10)).toBe(false));
  it("needs more on a site of which nobody knows what is usual", () => { expect(come({ ...site, usual: null }, 200, 10)).toBe(false); expect(come({ ...site, id: "s2", usual: null }, 1_000, 10)).toBe(true); });
  it("is never noticed where somebody switched it off", () => expect(come({ ...site, shield: "off" as never }, 1_000, 10)).toBe(false));

  it("switches it on in the middle of a page view, once, and says so to whoever wants to know", async () => {
    await makeSite("s1", { usual: usual(2) }); await insert("alert_rules", { site_id: "s1", name: "Rush", kind: "shield", config: {} });
    const now = Date.now(); for (let i = 0; i <= LEAST; i++) opened({ ...site, shield: "off" as never }, `v${i}`, "spam.example", new Date(now - 5 * MINUTE));
    await takeHit(hit(), headers()); const on = (await siteById("s1", true))!;
    expect(shieldOn(on)).toBe(true); expect(on.shield_until!.getTime() - on.shield_since!.getTime()).toBe(6 * 60 * MINUTE); expect(await takeHit(hit(), headers("4.4.4.4"))).toBe("again");
    const left = await chore.run(on, { state: {}, now: new Date(), signal: new AbortController().signal }) as { state: object };
    await chore.run(on, { state: left.state, now: new Date(), signal: new AbortController().signal }); await chore.run(on, { state: {}, now: new Date(), signal: new AbortController().signal });
    expect(await sql("select 1 from frondsight.sent where kind = 'shield' and place = 'raised'")).toHaveLength(1);
    expect(await shieldNow(on)).toMatchObject({ on: true, mode: "auto", held: 0 });
  });
  it("keeps it on for as long as it goes on", async () => {
    await makeSite("s1", { usual: usual(2), shield_since: new Date(Date.now() - 5 * 60 * MINUTE), shield_until: new Date(Date.now() + 60 * MINUTE) });
    await takeHit(hit(), headers()); expect(goesOn((await siteById("s1"))!, new Date())).toBe(false);
    for (let i = 0; i < LEAST; i++) await takeHit(hit(), headers(`5.5.${i >> 8}.${i & 255}`));
    const [{ until, since }] = await sql<{ until: Date; since: Date }>("select shield_until as until, shield_since as since from frondsight.sites"); expect(until.getTime()).toBeGreaterThan(Date.now() + 5.9 * 60 * MINUTE); expect(since.getTime()).toBeLessThan(Date.now() - 4 * 60 * MINUTE);
  });
});

describe("the switch", () => {
  const now = () => sql<{ shield: string; since: Date | null; until: Date | null }>("select shield, shield_since as since, shield_until as until from frondsight.sites").then(rows => rows[0]);
  it("remembers when it was on, and tells of it for a day", async () => {
    await makeSite("s1"); const at = new Date(), later = new Date(at.getTime() + 5 * MINUTE);
    await setShield("s1", "off", at); expect(await now()).toEqual({ shield: "off", since: null, until: null });
    await setShield("s1", "on", at); await setShield("s1", "on", later); expect(await now()).toEqual({ shield: "on", since: at, until: null });
    await setShield("s1", "auto", later); expect(await now()).toEqual({ shield: "auto", since: at, until: later }); const site = (await siteById("s1"))!; expect(shieldOn(site, later)).toBe(false);
    expect(await shieldNow(site, later)).toMatchObject({ on: false, until: later }); expect(await shieldNow(site, new Date(later.getTime() + 25 * 60 * MINUTE))).toBeNull();
    await setShield("s1", "off", new Date(later.getTime() + MINUTE)); expect((await now()).until).toEqual(later);
  });
});

it("what is usual is the middle of the last weeks, hour by hour", () => {
  const end = Math.floor(Date.UTC(2026, 0, 5, 12) / 3_600_000), hours = [1, 2, 3, 4].map(week => ({ hour: end - week * 168, n: week === 2 ? 90_000 : 60 * week })), got = usualOf(hours, 4, end)!;
  expect(got[hourOfWeek(end * 3_600_000)]).toBe(35); expect(got.filter(Boolean)).toHaveLength(1); expect(usualOf([], 0, end)).toBeNull();
  expect(rushFrom({ usual: got }, end * 3_600_000)).toBe(LEAST); expect(rushFrom({ usual: usual(100) }, 0)).toBe(800); expect(rushFrom({ usual: null }, 0)).toBe(UNKNOWN); expect(UA).toContain("Chrome");
});

it("is told in a sentence, with the clock of the site and what was held back by the day", () => {
  const now = new Date("2026-05-04T12:00:00Z"), since = new Date("2026-05-04T10:00:00Z"), until = new Date("2026-05-04T16:40:00Z"), say = (over: object) => sayShield({ mode: "auto", on: true, since, until, held: 12_400, ...over }, "Europe/Stockholm", now);
  expect(say({})).toBe("Spam protection is on until 18:40. 12,400 page views were held back today."); expect(say({ mode: "on", until: null, held: 0 })).toBe("Spam protection is on since 12:00."); expect(say({ on: false, until: since, held: 1 })).toBe("Spam protection was on until 12:00. 1 page view was held back today.");
  expect(say({ mode: "on", until: null, since: new Date("2026-05-01T10:00:00Z") })).toBe("Spam protection is on since 1 May, 12:00. 12,400 page views were held back since 1 May 2026.");
});
