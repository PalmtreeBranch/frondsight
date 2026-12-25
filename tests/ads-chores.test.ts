import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeMeta, wrong, type FakeMeta, type Ran } from "./fake-meta.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { countClickIds } from "../lib/ads/conversions.ts";
import { connectMeta, countMetaCosts, disconnectMeta, META_CHORE, metaState, readMetaSoon } from "../lib/ads/meta.ts";
import { acceptName } from "../lib/ads/names.ts";
import { costsCame, costSources, QUIET, stopWaiting } from "../lib/ads/quiet.ts";
import { saveCosts } from "../lib/ads/save.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { adsChores, metaTrouble } from "../lib/chores/ads.ts";
import { runChores } from "../lib/chores/run.ts";
import { choreRow } from "../lib/chores/soon.ts";
import { CHANNELS } from "../lib/ingest/channel.ts";
import type { Outside } from "../lib/core/outside.ts";
import type { Site } from "../lib/core/sites.ts";

const world = globalThis as unknown as { __frondsightOutside?: Outside }, DAY = 86_400_000, TOKEN = ["EAAB", "made-up-token-for-tests"].join("");
const errors = vi.spyOn(console, "error").mockImplementation(() => {});
let undo: (() => void)[] = [], box: Mailbox, meta: FakeMeta;
beforeAll(async () => {
  box = await openMailbox(); meta = await fakeMeta();
  // Without it the question for the sites with something to do looks through all visits.
  await sql("create index if not exists sessions_clicks on frondsight.sessions (site_id, started_at) where click_ids is not null");
});
afterAll(async () => { await box.close(); await meta.close(); await stop(); });
beforeEach(async () => { await reset(); await sql("delete from frondsight.chores"); box.letters.length = 0; box.refuse = () => false; errors.mockClear(); Object.assign(process.env, { SMTP_URL: box.url, MAIL_FROM: "FrondSight <stats@example.com>", PUBLIC_URL: "https://stats.example.com" }); });
afterEach(() => { for (const back of undo) back(); undo = []; for (const name of ["SMTP_URL", "MAIL_FROM", "PUBLIC_URL"]) delete process.env[name]; delete world.__frondsightOutside; });

const chore = (id: string) => adsChores.find(one => one.id === id)!, told = () => box.letters.map(({ headers }) => headers.subject);
const visit = (site: string, days: number, ids: object | null = { gclid: "made-up-id-of-a-click" }) => insert("sessions", { id: randomUUID(), site_id: site, visitor_id: `p${randomUUID()}`, started_at: new Date(Date.now() - days * DAY), last_at: new Date(), click_ids: ids });
/** What the scheduler does, for one of the chores. Everything that is not due yet is due now. */
const round = async (id: string) => { const one = chore(id); await runChores(one.outside ? "outside" : "quick", { chores: [one], fresh: true }); await sql("update frondsight.chores set next_at = now() where id = $1 and last_at is null", [id]); return runChores(one.outside ? "outside" : "quick", { chores: [one] }); };

describe("tidying up the ids of clicks", () => {
  it("takes them away after ninety days, and at once when the site keeps them no more", async () => {
    for (const [id, keeps] of [["keeps", true], ["fresh", true], ["off", false], ["never", false], ["closed", false]] as const) await makeSite(id, { keep_click_ids: keeps });
    await visit("keeps", 89.9); await visit("keeps", 90.1); await visit("keeps", 200, null); await visit("fresh", 89); await visit("off", 1); await visit("off", 95); await visit("never", 200, null); await visit("closed", 1); await sql("update frondsight.sites set closed_at = now() where id = 'closed'");
    expect(await round("ads")).toBe(2); expect(await Promise.all(["keeps", "fresh", "off"].map(countClickIds))).toEqual([1, 1, 0]); expect(await sql("select 1 from frondsight.sessions")).toHaveLength(8);
    // Nobody has anything left to do, so nobody stands in the list any more.
    expect(await round("ads")).toBe(0); expect(await sql("select 1 from frondsight.chores")).toEqual([]);
  });
  it("goes on until all are gone", async () => {
    await makeSite("s1"); await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, click_ids) select gen_random_uuid(), 's1', 'p' || i, now(), now(), '{}' from generate_series(1, 11000) i");
    expect(await round("ads")).toBe(1); expect(await countClickIds("s1")).toBe(0);
  });
});

describe("costs that stop coming", () => {
  let site: Site;
  const daily = (id = "s1") => async (now: string, over: { site?: Site } = {}) => {
    const row = await choreRow(QUIET, id), done = await chore(QUIET).run(over.site ?? site, { state: row?.state ?? {}, now: new Date(now), signal: AbortSignal.timeout(20_000) }) ?? {};
    await sql("insert into frondsight.chores (id, site_id, state) values ($1, $2, $3) on conflict (id, coalesce(site_id, '')) do update set state = excluded.state", [QUIET, id, done.state]); await sendDue(async () => {}); return done;
  };
  /** Something came at this moment. */
  const came = (source: string, at: string, id = "s1") => sql("insert into frondsight.signals (site_id, kind, detail, last_at) values ($1, 'spend', $2, $3) on conflict (site_id, kind, detail) do update set last_at = excluded.last_at", [id, source, at]);
  const day = (n: number, time = "05:00:00Z") => `2026-12-${String(n).padStart(2, "0")}T${time}`;
  /** Each morning at four the script comes, and at five somebody looks. `days` are the ones on which it came. */
  const december = async (source: string, days: readonly number[], from: number, to: number, look = daily()) => { for (let n = from; n <= to; n++) { if (days.includes(n)) await came(source, day(n, "04:00:00Z")); await look(day(n)); } };
  beforeEach(async () => { site = await makeSite("s1", { currency: "SEK", name: "Acme", alert_emails: ["jo@example.com"] }); });

  it("is told once, after three days, to whoever gets the messages", async () => {
    await december("google", [18, 19, 20, 21], 18, 23); expect(told()).toEqual([]);
    await daily()(day(24)); await daily()(day(25)); await daily()(day(26)); expect(told()).toEqual(["Acme: Costs of Google Ads have stopped"]);
    expect(box.letters[0]).toMatchObject({ to: ["jo@example.com"], text: expect.stringContaining("The last costs of Google Ads came on 21 Dec 2026. A script in Google Ads runs as the person who authorised it, and stops when they lose access to the account.") }); expect(box.letters[0].text).toContain("https://stats.example.com/s1/sources?view=spend");
    // It runs again, and stops once more.
    await december("google", [27, 28], 27, 30); expect(told()).toHaveLength(1); await daily()(day(31)); expect(told()).toHaveLength(2);
  });
  it("says nothing about a script that still comes and says that nothing was spent, nor about what came once or twice", async () => {
    await costsCame("s1", "Google "); expect(await sql("select kind, detail from frondsight.signals")).toEqual([{ kind: "spend", detail: "google" }]); await sql("delete from frondsight.signals");
    await december("google", [...Array(31).keys()], 1, 31); await december("bing", [1, 2], 1, 31); expect(told()).toEqual([]);
  });
  it("waits longer for what comes once a week or on working days", async () => {
    await december("linkedin", [1, 8, 15], 1, 23); expect(told()).toEqual([]); await daily()(day(24)); expect(told()).toEqual(["Acme: Costs of LinkedIn have stopped"]); expect(box.letters[0].text).toContain("Look at the program that sends them.");
    // 1 December 2026 was a Tuesday.
    await reset(); site = await makeSite("s1", { currency: "SEK", name: "Acme", alert_emails: ["jo@example.com"] }); await sql("delete from frondsight.chores"); box.letters.length = 0; await december("tiktok", [1, 2, 3, 4, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18], 1, 22); expect(told()).toEqual([]); await daily()(day(23)); expect(told()).toHaveLength(1);
  });
  it("puts what stops together into one message", async () => {
    for (const n of [18, 19, 20]) { await came("google", day(n, "04:00:00Z")); await came("bing", day(n, "04:00:00Z")); await came("reddit", day(n, "04:00:00Z")); await daily()(day(n)); } await came("reddit", day(23, "04:00:00Z")); await daily()(day(21)); await daily()(day(22)); await daily()(day(23));
    expect(told()).toEqual(["Acme: Costs of ads have stopped"]); expect(box.letters[0].text).toMatch(/Microsoft Advertising came on 20 Dec 2026[\s\S]*Google Ads came on 20 Dec 2026/); expect(box.letters[0].text).not.toContain("Reddit");
  });
  it("waits for somebody who gets messages, and then for the mail server", async () => {
    await december("google", [18, 19, 20], 18, 22); await daily()(day(23), { site: { ...site, alert_emails: [] } }); expect(await sql("select 1 from frondsight.sent")).toEqual([]);
    box.refuse = () => "later"; await daily()(day(23, "06:00:00Z")); expect(told()).toEqual([]);
    box.refuse = () => false; await sql("update frondsight.sent set try_at = now() where try_at is not null"); await daily()(day(23, "07:00:00Z")); expect(told()).toHaveLength(1);
  });
  it("does not take a pause of our own for one of the script", async () => {
    // Nobody looked from the 21st to the 25th, because the server was down, and the script could not have come.
    await december("google", [18, 19, 20], 18, 20); await daily()(day(26)); await daily()(day(27)); expect(told()).toEqual([]); await daily()(day(28)); expect(told()).toEqual([]); await daily()(day(29)); expect(told()).toHaveLength(1);
  });
  it("waits for nothing while the workspace takes nothing in", async () => {
    undo.push(hostedOn({ SMTP_URL: box.url })); const [on, off] = [await workspaceIn("active"), await workspaceIn("ended", { ended_at: new Date(Date.now() - 20 * DAY) })];
    for (const workspace of [on, off]) await makeMember("jo@example.com", "admin", workspace);
    site = await makeSite("h1", { workspace_id: on, name: "Acme", alert_emails: ["jo@example.com"] }); const closed = await makeSite("h2", { workspace_id: off, name: "Other", alert_emails: ["jo@example.com"] });
    for (const id of ["h1", "h2"]) for (const n of [18, 19, 20, 21, 22, 23, 24]) { if (n < 21) await came("google", day(n, "04:00:00Z"), id); await daily(id)(day(n), { site: id === "h1" ? site : closed }); }
    expect(told()).toEqual(["Acme: Costs of Google Ads have stopped"]);
  });
  it("shows for each source how it stands", async () => {
    const cost = (date: string, source: string | null, amount: number, over = {}) => ({ from: date, to: date, channel: CHANNELS[0], source, campaign: "brand", amount, ...over }), NOW = new Date(day(24, "12:00:00Z"));
    await saveCosts("s1", [cost(day(20).slice(0, 10), "google", 100, { campaignId: "1" }), cost(day(21).slice(0, 10), "google", 50.5, { campaignId: "2" }), cost("2025-12-21", "google", 1_000), cost("2026-11-24", "linkedin", 0, { impressions: 5 }), { ...cost("2026-12-01", null, 310), to: "2026-12-31" }]);
    await december("google", [18, 19, 20, 21], 18, 24); await came("bing", day(24, "03:00:00Z"));
    expect(await costSources(site, NOW)).toEqual([
      { source: null, platform: null, label: "Without a source", by: "hand", first: "2026-12-01", last: "2026-12-31", amount: 240, campaigns: 1, sign: null, quiet: null },
      { source: "google", platform: "google", label: "Google Ads", by: "program", first: "2025-12-21", last: "2026-12-21", amount: 150.5, campaigns: 2, sign: new Date(day(21, "04:00:00Z")), quiet: expect.stringContaining("The last costs of Google Ads came on 21 Dec 2026.") },
      { source: "linkedin", platform: "linkedin", label: "LinkedIn", by: "hand", first: "2026-11-24", last: "2026-11-24", amount: 0, campaigns: 0, sign: null, quiet: null },
      { source: "bing", platform: "microsoft", label: "Microsoft Advertising", by: "hand", first: null, last: null, amount: 0, campaigns: 0, sign: new Date(day(24, "03:00:00Z")), quiet: null },
    ]);
    // It came again a moment ago, and nobody has looked since.
    await came("google", day(24, "11:00:00Z")); expect((await costSources(site, NOW))[1]).toMatchObject({ by: "program", quiet: null });
  });
  it("follows a source that was given another name, and stops waiting when somebody says so", async () => {
    await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: "d1", started_at: day(20), last_at: day(20), utm_source: "adwords" }); await saveCosts("s1", [{ from: "2026-12-20", to: "2026-12-20", channel: "Paid search", source: "google", campaign: "brand", amount: 5 }]);
    await acceptName("s1", { kind: "source", says: "google", name: "adwords" }); await december("google", [18, 19, 20], 18, 23);
    expect(await costSources(site, new Date(day(23, "12:00:00Z")))).toMatchObject([{ source: "adwords", platform: "google", by: "program", quiet: expect.stringContaining("Google Ads") }]); expect(told()).toHaveLength(1);
    await stopWaiting("s1", "adwords"); expect(await costSources(site, new Date(day(23, "12:00:00Z")))).toMatchObject([{ source: "adwords", by: "hand", sign: null, quiet: null }]); await daily()(day(24)); expect((await choreRow(QUIET, "s1"))!.state).toMatchObject({ heard: [] });
  });
});

describe("Meta in the background", () => {
  const ran = (day: string, spend: string, id = "120212345678900123", name = "Spring launch"): Ran => ({ day, id, name, spend, shown: 100, clicks: 3 }), ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  let site: Site, jo: string;
  beforeEach(async () => {
    world.__frondsightOutside = { instead: url => (url.hostname === "graph.facebook.com" ? `http://127.0.0.1:${meta.port}` : undefined), wait: async () => {} };
    for (const list of [meta.tokens, meta.accounts, meta.ended, meta.reports] as { clear(): void }[]) list.clear();
    meta.asked.length = 0; meta.instead.length = 0; Object.assign(meta, { most: 500, tooMany: Infinity, rounds: 0, status: "Job Completed" });
    meta.accounts.set("1234567890", { name: "Acme", currency: "SEK", zone: "UTC", ran: [ran(ago(1), "610.2"), ran(ago(2), "90.05"), ran(ago(20), "12")] }); meta.tokens.set(TOKEN, ["1234567890"]);
    site = await makeSite("s1", { currency: "SEK", name: "Acme", timezone: "UTC", alert_emails: ["jo@example.com"] }); jo = (await makeMember("jo@example.com")).id;
  });
  const connect = (over = {}) => connectMeta(site, jo, TOKEN, over), stored = async () => (await sql("select amount from frondsight.spend order by first_day desc")).map(row => row.amount), wait = async () => (await sql("select extract(epoch from next_at - now()) / 60 as n from frondsight.chores where id = $1", [META_CHORE]))[0].n as number;
  const due = () => sql("update frondsight.chores set next_at = now()"), run = async () => { const done = await runChores("outside", { chores: adsChores, fresh: true }); await sendDue(async () => {}); return done; };

  it("reads everything right after connecting, and then once a night", async () => {
    await connect(); expect(await run()).toBe(1); expect(await stored()).toEqual([610.2, 90.05, 12]); expect(await countMetaCosts("s1")).toBe(3);
    const { next, okAt } = await metaState("s1"); expect(okAt).not.toBeNull(); expect(await wait()).toBeCloseTo((next!.getTime() - Date.now()) / 60_000, -1); expect((await choreRow(META_CHORE, "s1"))!.state).toEqual({});
    // Somebody else's chore wakes it too early. Meta is not asked for that.
    const asked = meta.asked.length; await due(); await run(); expect(meta.asked).toHaveLength(asked); expect(await wait()).toBeCloseTo((next!.getTime() - Date.now()) / 60_000, -1);
    await readMetaSoon("s1"); await run(); expect(meta.asked.length).toBeGreaterThan(asked); expect(told()).toEqual([]);
    await disconnectMeta(site, { amounts: true }); expect(await run()).toBe(0); expect(await sql("select 1 from frondsight.chores")).toEqual([]); expect(await countMetaCosts("s1")).toBe(0);
  });
  it("stays where it was when Meta wants a pause, and goes on after it", async () => {
    let n = 0; await connect(); meta.instead.push(({ path }) => (path.endsWith("insights") && ++n > 2 ? { ...wrong(17), headers: { "x-business-use-case-usage": JSON.stringify({ 1: [{ estimated_time_to_regain_access: 7 }] }) } } : undefined));
    await run(); const before = await choreRow(META_CHORE, "s1"); expect(before).toMatchObject({ failed: 0, state: { reading: { accounts: ["1234567890"] } } }); expect(await wait()).toBeCloseTo(7, 0); expect(await stored()).toEqual([610.2, 90.05]); expect(told()).toEqual([]);
    meta.instead.length = 0; await due(); await sql("update frondsight.outside set settings = settings - 'wait'"); await run(); expect(await stored()).toEqual([610.2, 90.05, 12]); expect((await choreRow(META_CHORE, "s1"))!.state).toEqual({});
  });
  it("tells once when only a person can mend it, and begins anew with what was mended", async () => {
    await connect(); await run(); meta.tokens.clear(); await readMetaSoon("s1"); await run(); expect(told()).toEqual(["Acme: Costs of Meta have stopped"]); expect(box.letters[0].text).toContain("Make a new one as in step 7, and paste it here."); expect(box.letters[0].text).not.toContain(TOKEN);
    for (let i = 0; i < 3; i++) { await due(); await run(); } await readMetaSoon("s1"); await run(); expect(told()).toHaveLength(1);
    meta.tokens.set(TOKEN, ["1234567890"]); await connect(); await run(); expect((await metaState("s1")).problem).toBeNull(); expect((await choreRow(META_CHORE, "s1"))!.state).toEqual({});
    meta.tokens.clear(); await readMetaSoon("s1"); await run(); expect(told()).toHaveLength(2);
  });
  it("keeps what it has read while its message waits for the mail server", async () => {
    await connect({ days: 60, now: new Date(Date.now() - 50 * DAY) }); box.refuse = () => "later"; await run(); expect(await stored()).toEqual([610.2, 90.05, 12]); expect(await choreRow(META_CHORE, "s1")).toMatchObject({ failed: 0 }); expect(told()).toEqual([]);
    box.refuse = () => false; await sql("update frondsight.sent set try_at = now() where try_at is not null"); await due(); await run(); expect(told()).toEqual(["Acme: Costs of Meta will stop soon"]); expect(box.letters[0].text).toMatch(/The token for Meta ends on \d+ \w+ \d{4}\. Make a new one as in step 7/); await due(); await run(); expect(told()).toHaveLength(1);
  });
  it("asks nothing for a workspace that takes nothing in", async () => {
    undo.push(hostedOn({ SMTP_URL: box.url })); const id = await workspaceIn("ended", { ended_at: new Date(Date.now() - 20 * DAY) }); site = await makeSite("h1", { workspace_id: id, currency: "SEK" }); await connect(); const asked = meta.asked.length; await run(); expect(meta.asked).toHaveLength(asked); expect(await wait()).toBeCloseTo(60, 0);
  });
  it("knows what to say", () => {
    const now = new Date("2026-12-23T12:00:00Z"), state = { label: "", connected: true, chooses: true, campaigns: [], every: true, accounts: [{ id: "1", name: "Acme", currency: "SEK", zone: "UTC", chosen: true, last: null }], problem: null, reading: false, since: new Date("2026-12-01T00:00:00Z"), okAt: new Date("2026-12-22T04:00:00Z"), next: null, until: null, rest: null, doubled: [] }, say = (over: object) => metaTrouble({ ...state, ...over }, now, "UTC");
    expect(say({})).toBeNull(); expect(say({ problem: { why: "choose", text: "Choose." }, okAt: null })).toBeNull(); expect(say({ problem: { why: "later", text: "Later." } })).toBeNull();
    expect(say({ problem: { why: "later", text: "Later." }, okAt: new Date("2026-12-20T12:00:00Z") })).toMatchObject({ key: "meta:late:2026-12-20", subject: "Costs of Meta have stopped", text: "The last costs of Meta came on 20 Dec 2026. Later." });
    expect(say({ problem: { why: "later", text: "Later." }, okAt: null })).toMatchObject({ key: "meta:late:2026-12-01", subject: "Costs of Meta do not come", text: "No costs have come since Meta was connected on 1 Dec 2026. Later." });
    expect(say({ problem: { why: "right", text: "Right." } })).toMatchObject({ key: "meta:right", subject: "Costs of Meta have stopped", text: "Right." }); expect(say({ problem: { why: "right", text: "Right." }, accounts: [...state.accounts, { ...state.accounts[0], id: "2" }] })).toMatchObject({ subject: "Some costs of Meta do not come" });
    expect(say({ until: new Date("2027-01-06T12:00:01Z") })).toBeNull(); expect(say({ until: new Date("2027-01-06T11:00:00Z") })).toMatchObject({ key: "meta:until:2027-01-06" });
  });
  it("stands among the sources as what we read ourselves", async () => {
    await connect(); await run(); const now = new Date(); expect(await costSources(site, now)).toMatchObject([{ source: "facebook", platform: "meta", by: "us", campaigns: 1, amount: 712.25, quiet: null }]);
    expect((await costSources(site, new Date(now.getTime() + 4 * DAY)))[0].quiet).toMatch(/^The last costs of Meta came on /);
  });
});
