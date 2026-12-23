import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hostedOn, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { chanceOf, learn, lookAt, LOOKS, Looks, signsBefore, stepAt, sumOf, type Diary, type Weights } from "../lib/insights/learn.ts";
import type { Step } from "../lib/query/conditions.ts";
import type { Site } from "../lib/core/sites.ts";
const score = await import("../lib/insights/score.ts");
const { isoDate } = await import("../lib/query/range.ts");

const DAY = 86_400_000, NOW = new Date("2026-12-23T03:00:00Z"), ZONE = "Europe/Stockholm", STEPS: Step[] = [{ event: "step_0" }, { event: "step_1" }, { event: "step_2" }, { event: "invited", label: "Invited two people" }], AT = { day: "2026-12-23", since: "2025-01-01T00:00:00.000Z", own: false };
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
interface Company { accounts: number; seed: number; daily: number; fades?: number; /** Share that pays on the first day. */ atOnce?: number; /** How many times as likely somebody pays from the day on which they invited. */ invites?: number; /** The same for a channel. */ search?: number }
/** A company of which the truth is known. Some of its accounts are far busier than others, and whoever pays does so on some day, which has to do with nothing but what is asked for here. */
function company({ accounts, seed, daily, fades = 25, atOnce = 0.02, invites = 1, search = 1 }: Company): Diary[] {
  const next = random(seed), normal = () => Math.sqrt(-2 * Math.log(next() || 1e-9)) * Math.cos(2 * Math.PI * next()), channels = ["Direct", "Organic search", "Referral", "Email", null], rows: Diary[] = [];
  for (let i = 0; i < accounts; i++) {
    const age = Math.floor(next() * 400), keen = Math.exp(normal() * 0.8), channel = channels[Math.floor(next() * channels.length)], stays = 5 + 60 * next() ** 2, invited = next() < 0.15 ? Math.floor(next() * 10) : -1, row: Diary = { id: `a${String(i).padStart(5, "0")}`, channel, age, paid: next() < atOnce ? 0 : null, days: [], events: [], did: [], people: [0] };
    for (let day = 0; day < age && row.paid === null; day++) {
      let did = 0, events = 0;
      if (day === 0 || next() < Math.min(0.95, 0.5 * keen * Math.exp(-day / stays))) { for (let step = 0; step < 3; step++) if (next() < 0.12 * keen) did |= 2 << step; if (next() < 0.1) did |= 1; events = 5 + Math.floor(12 * keen * next()); }
      if (invited === day) { did |= 16; events += 2; row.people.push(day, day); }
      if (day > 0 && next() < daily * Math.exp(-day / fades) * (invited >= 0 && invited < day ? invites : 1) * (channel === "Organic search" ? search : 1)) row.paid = day;
      else if (events) { row.days.push(day); row.events.push(events); row.did.push(did); }
    }
    rows.push(row);
  }
  return rows;
}
const looksAt = (rows: Diary[]) => { const old = rows.filter(row => row.age >= 30).sort((a, b) => b.age - a.age || (a.id < b.id ? -1 : 1)), looks = new Looks(old.length); old.forEach((row, i) => looks.add(row, Math.floor((4 * i) / old.length))); return looks; };
const learnt = (made: Company) => learn(looksAt(company(made)), STEPS, AT);
const known = (learned: ReturnType<typeof learn> | null): Weights => { if (learned?.kind !== "known") throw new Error(`It learned nothing: ${learned?.kind}`); return learned; };

describe("learning from a company of which the truth is known", () => {
  it.each([["a small one", { accounts: 220, daily: 0.02 }], ["one of middle size", { accounts: 1000, daily: 0.01 }], ["a large one", { accounts: 4000, daily: 0.006, fades: 40 }], ["one where most pay on the first day", { accounts: 1500, daily: 0.006, fades: 15, atOnce: 0.3 }]] as const)("finds nothing where nothing matters: %s", (_, made) => {
    const found = Array.from({ length: 20 }, (_, i) => learnt({ ...made, seed: 1000 + i }).kind);
    expect(found).not.toContain("few"); expect(found.filter(kind => kind === "known").length).toBeLessThanOrEqual(1);
  });
  it("finds what matters, and says it as often as it comes true", () => {
    const made = { accounts: 2500, daily: 0.006, invites: 8, search: 3 }, weights = known(learnt({ ...made, seed: 7 })), invited = weights.signs.find(sign => sign.id === "step:3")!, search = weights.signs.find(sign => sign.id === "channel:Organic search")!;
    expect(invited.paid).toBeGreaterThan(3 * invited.others); expect(invited.has).toBeGreaterThan(1); expect(invited.lacks).toBeLessThan(0); expect(search.has).toBeGreaterThan(0.3);
    // On other accounts of the same company, which it has never seen.
    const said = Array.from({ length: 5 }, () => ({ n: 0, paid: 0, thought: 0 }));
    for (const seed of [8, 9, 10, 11]) for (const row of company({ ...made, seed })) for (let k = 0; k < LOOKS.length && LOOKS[k] + 30 <= row.age && (row.paid === null || row.paid >= LOOKS[k]); k++) {
      const chance = chanceOf(weights, k, sumOf(weights.signs, signsBefore(row, LOOKS[k]), row.channel))!, step = said[stepAt(chance) - 1];
      step.n++; step.thought += chance; if (row.paid !== null && row.paid < LOOKS[k] + 30) step.paid++;
    }
    const enough = said.filter(step => step.n >= 100);
    expect(enough.length).toBeGreaterThanOrEqual(4);
    for (const { n, paid, thought } of enough) expect(Math.abs(paid - thought) / n).toBeLessThan(0.02 + 0.2 * (thought / n));
    for (let i = 1; i < enough.length; i++) expect(enough[i].paid / enough[i].n).toBeGreaterThan(enough[i - 1].paid / enough[i - 1].n);
  });
  it("believes less of signs that say the same thing twice", () => {
    // Whoever invited has more people too, so both signs stand there, and the sum counts them twice.
    const weights = known(learnt({ accounts: 2500, daily: 0.006, invites: 8, seed: 7 }));
    expect(weights.signs.map(sign => sign.id)).toEqual(expect.arrayContaining(["step:3", "people"]));
    expect(weights.trust).toBeGreaterThan(0.35); expect(weights.trust).toBeLessThan(0.75);
  });
  it("does not take what came with the payment or after it for a sign of it", () => {
    const rows = company({ accounts: 1500, daily: 0.01, seed: 3 });
    for (const row of rows) if (row.paid !== null) for (let day = row.paid; day < Math.min(row.age, row.paid + 60); day++) { row.days.push(day); row.events.push(90); row.did.push(31); row.people.push(day); }
    expect(learn(looksAt(rows), STEPS, AT).kind).toBe("same");
  });
  it("does not take accounts that had no time to pay for accounts that never do", () => {
    // Since a month ago everybody is asked to invite somebody. Whoever began since then has hardly paid yet.
    const rows = company({ accounts: 2000, daily: 0.01, fades: 60, seed: 5 });
    for (const row of rows) if (row.age < 90 && row.days.length) row.did[0] |= 16;
    const looks = looksAt(rows), old = rows.filter(row => row.age >= 31 && row.paid !== 0).sort((a, b) => b.age - a.age || (a.id < b.id ? -1 : 1));
    expect(looks.where(i => LOOKS[looks.look[i]] + 30 > old[looks.who[i]].age)).toHaveLength(0); expect(looks.accounts).toBe(old.length);
    expect(learn(looks, STEPS, AT).kind).toBe("same");
  });
  it("says when there are too few, and how many paid before there was anything to see", () => {
    const rows = company({ accounts: 260, daily: 0.004, atOnce: 0.2, seed: 2 }), learned = learn(looksAt(rows), STEPS, AT), old = rows.filter(row => row.age >= 31);
    expect(learned).toMatchObject({ kind: "few", atOnce: old.filter(row => row.paid === 0).length }); expect(learned.customers).toBeLessThan(30); expect(learned.customers).toBeGreaterThan(3);
    // Nearly all pay: then there are too few of the others.
    expect(learnt({ accounts: 300, daily: 0.3, fades: 400, seed: 1 })).toMatchObject({ kind: "few" });
    expect(learn(new Looks(0), STEPS, AT)).toEqual({ kind: "few", customers: 0, others: 0, atOnce: 0, ...AT });
  });
  it("needs 30 customers and 60 others, and not one less", () => {
    const row = (i: number, paid: number | null): Diary => ({ id: `${i}`, channel: null, age: 200, paid, days: [0], events: [3], did: [paid === null ? 0 : 2], people: [] });
    const with_ = (payers: number, others: number) => { const looks = new Looks(payers + others); for (let i = 0; i < payers + others; i++) looks.add(row(i, i % (payers + others) < payers ? 5 : null), i % 4); return learn(looks, STEPS, AT).kind; };
    expect([with_(30, 60), with_(29, 60), with_(30, 59)]).toEqual(["known", "few", "few"]);
  });
  it("keeps quiet about an age that nobody has reached yet", () => {
    // Watched for 200 days: accounts of 170 days are the oldest of which it is known what came next.
    const weights = known(learn(looksAt(company({ accounts: 4000, daily: 0.01, invites: 8, seed: 4 }).filter(row => row.age < 200)), STEPS, AT));
    expect(weights.usual.map(base => base !== null)).toEqual(LOOKS.map(day => day <= 150));
    expect([0, 1, 2, 3, 6, 7, 364, 9_999].map(lookAt)).toEqual([-1, 0, 0, 1, 1, 2, 15, 15]);
    expect(chanceOf(weights, lookAt(185), 3)).toBeNull(); expect(chanceOf(weights, lookAt(175), 3)).not.toBeNull(); expect(chanceOf(weights, -1, 3)).toBeNull();
  });
  it("does not come and go with every night: what sorted well before may slip a little", () => {
    const kinds = (knew: boolean) => Array.from({ length: 60 }, (_, i) => learn(looksAt(company({ accounts: 420, daily: 0.006, invites: 4, seed: 300 + i })), STEPS, AT, knew).kind === "known");
    const fresh = kinds(false), still = kinds(true);
    expect(fresh.every((yes, i) => !yes || still[i])).toBe(true); expect(still.filter(Boolean).length).toBeGreaterThan(fresh.filter(Boolean).length);
  });
  it("counts days, people and first days as they were at the time", () => {
    const row: Diary = { id: "a", channel: null, age: 40, paid: null, days: [-2, 0, 3, 6, 7, 20], events: [1, 2, 0, 3, 40, 1], did: [1, 0, 4, 1, 1, 2], people: [0, 5, 30] }, at = (day: number) => signsBefore(row, day), has = (day: number, bit: number) => ((at(day) >>> bit) & 1) === 1;
    // Bits 12 to 16: 2, 3, 5, 10, 20 days. 17 to 19: 1, 2, 4 of the last seven. 20 to 23: 2, 3, 5, 10 people. 24 to 29: 5, 10, 25 and more things in the first week. 30 and 31: prices on 1 and 3 days.
    expect([has(1, 12), has(1, 13), has(7, 13), has(7, 14), has(21, 14)]).toEqual([true, false, true, false, true]);
    expect([has(7, 18), has(14, 17), has(14, 18), has(15, 17), has(30, 17), has(21, 17)]).toEqual([true, true, false, false, false, true]);
    expect([has(5, 20), has(6, 20), has(30, 21), has(31, 21)]).toEqual([false, true, false, true]);
    expect([has(6, 24), has(7, 24), has(40, 24), has(40, 25)]).toEqual([false, true, true, false]);
    expect([has(1, 30), has(7, 31), has(8, 31)]).toEqual([true, false, true]);
    // What only a payment company said is a step, and no day on which somebody was here.
    expect([has(3, 1), has(4, 1), has(20, 0), has(21, 0)]).toEqual([false, true, false, true]);
  });
});

describe("the score of a site", () => {
  const paying = (over: Partial<Diary> = {}): Diary => ({ id: "x", channel: "Email", age: 20, paid: null, days: [0], events: [3], did: [0], people: [0], ...over });
  let site: Site;
  beforeAll(async () => { await reset(); });
  beforeEach(async () => { await reset(); site = await makeSite("s1"); });
  afterAll(stop);

  /** Stores a company as a site has it: accounts, people, events and payments. An account began at ten in the morning, by the clock of the site. */
  async function store(rows: Diary[], source = "browser") {
    const today = isoDate(NOW, ZONE), accounts: unknown[][] = [[], [], []], users: unknown[][] = [[], [], []], events: unknown[][] = [[], [], [], [], [], [], []], id = "s1";
    const at = (row: Diary, day: number, seconds = 0) => `${row.age - day} ${seconds}`;
    for (const row of rows) {
      accounts[0].push(row.id); accounts[1].push(row.channel); accounts[2].push(at(row, 0));
      row.people.forEach((day, i) => { users[0].push(`${row.id}-${i}`); users[1].push(row.id); users[2].push(at(row, day, 5)); });
      row.days.forEach((day, i) => {
        const names: [string, string | null][] = []; let left = row.events[i];
        for (let bit = 0; bit < 5; bit++) if ((row.did[i] >>> bit) & 1) { names.push(bit ? [bit === 4 ? "invited" : `step_${bit - 1}`, null] : ["$pageview", "/pricing"]); left--; }
        while (left-- > 0) names.push(["$pageview", "/app"]);
        names.forEach(([name, path], n) => { events[0].push(row.id); events[1].push(at(row, day, n)); events[2].push(name); events[3].push(path); events[4].push(source); events[5].push(null); events[6].push(`${row.id}-${name === "invited" ? 1 : 0}`); });
      });
      if (row.paid !== null) { events[0].push(row.id); events[1].push(at(row, row.paid, 7200)); events[2].push("invoice_paid"); events[3].push(null); events[4].push("stripe"); events[5].push(100); events[6].push(null); }
    }
    const moment = (text: string) => `((($2::date - split_part(${text}, ' ', 1)::int)::timestamp + interval '10 hours' + split_part(${text}, ' ', 2)::int * interval '1 second') at time zone $3)`;
    await sql(`insert into frondsight.accounts (site_id, id, channel, created_at) select $1, x.id, x.channel, ${moment("x.at")} from unnest($4::text[], $5::text[], $6::text[]) as x(id, channel, at)`, [id, today, ZONE, ...accounts]);
    await sql(`insert into frondsight.users (site_id, id, account_id, first_seen_at) select $1, x.id, x.account, ${moment("x.at")} from unnest($4::text[], $5::text[], $6::text[]) as x(id, account, at)`, [id, today, ZONE, ...users]);
    await sql(`insert into frondsight.events (site_id, account_id, ts, name, path, source, revenue, currency, user_id) select $1, x.account, ${moment("x.at")}, x.name, x.path, x.source, x.revenue, case when x.revenue is not null then 'SEK' end, x.person from unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::numeric[], $10::text[]) as x(account, at, name, path, source, revenue, person)`, [id, today, ZONE, ...events]);
    // Postgres does this by itself a minute after so much was stored. Until then it takes the table for an empty one.
    await sql("analyze frondsight.events"); await sql("analyze frondsight.accounts"); await sql("analyze frondsight.users");
  }
  const funnel = (steps: unknown[] = STEPS, extra: Record<string, unknown> = {}) => insert("funnels", { site_id: "s1", name: "Main", steps: JSON.stringify(steps), ...extra });
  const all = async (weights: Weights, options: Parameters<typeof score.scoreSome>[2] = {}) => { const sum = { read: 0, changed: 0, risen: [] as { id: string; signs: string[] }[], rounds: 0 }; let after: string | null = ""; while (after !== null) { const some: Awaited<ReturnType<typeof score.scoreSome>> = await score.scoreSome(site, weights, { now: NOW, limit: 700, ...options, after }); sum.read += some.read; sum.changed += some.changed; sum.risen.push(...some.risen); sum.rounds++; ({ after } = some); } return sum; };
  const scores = async () => new Map((await sql<{ id: string; score: number | null; score_why: string[] | null }>("select id, score, score_why from frondsight.accounts where site_id = 's1' order by id")).map(row => [row.id, row]));
  const MADE = { accounts: 900, daily: 0.01, invites: 8, search: 3, seed: 21 };

  it("reads from the database what the company did, day by day", async () => {
    const rows = company({ accounts: 120, daily: 0.05, invites: 5, seed: 9 });
    await store(rows);
    const read = await score.diaries(site, rows.map(row => row.id), STEPS, { ...AT, learning: true });
    expect(read.map(({ id, channel, age, paid, days, events, did, people }) => ({ id, channel, age, paid, days, events, did, people: [...people].sort((a, b) => a - b) })).sort((a, b) => (a.id < b.id ? -1 : 1)))
      // Nothing of today is in it, and an account that paid on the first day did nothing before.
      .toEqual(rows.map(row => ({ ...row, people: row.people.slice(0, 10) })));
    // Nobody learns from what a customer did, so it is not read when accounts get their step.
    expect((await score.diaries(site, rows.map(row => row.id), STEPS, { ...AT, learning: false })).every(row => (row.paid === null ? row.days.length > 0 || row.age === 0 : !row.days.length && !row.people.length))).toBe(true);
  });
  it("learns the same from the database as from the company itself, and gives everybody their step", async () => {
    const rows = company(MADE);
    await store(rows); await funnel();
    // The database goes back further, but the tracker has seen enough by itself.
    await insert("events", { site_id: "s1", account_id: "a00001", ts: new Date(NOW.getTime() - 900 * DAY), name: "older", source: "sync" });
    const weights = known(await score.learnFrom(site, { now: NOW })), from = learn(looksAt(rows), STEPS, { ...AT, since: weights.since });
    expect(weights.own).toBe(false);
    expect(weights.signs.map(sign => sign.id).sort()).toEqual(known(from).signs.map(sign => sign.id).sort()); expect([weights.customers, weights.others]).toEqual([known(from).customers, known(from).others]);
    const first = await all(weights), found = await scores();
    expect(first).toMatchObject({ read: 900, rounds: 2 });
    for (const row of rows) {
      const chance = row.paid === null && row.age > 0 ? chanceOf(weights, lookAt(row.age), sumOf(weights.signs, signsBefore(row, row.age), row.channel)) : null;
      expect(found.get(row.id)!.score, row.id).toBe(chance === null ? null : stepAt(chance));
    }
    const given = [...found.values()].filter(row => row.score !== null);
    expect(new Set(given.map(row => row.score)).size).toBeGreaterThanOrEqual(3); expect(first.changed).toBe(given.length);
    expect(given.every(row => row.score_why!.length > 0 && row.score_why!.length <= 3)).toBe(true);
    expect(first.risen.map(({ id }) => id).sort()).toEqual(given.filter(row => row.score === 5).map(row => (row as { id: string }).id).sort());
    // The next night nothing has changed, so nothing is written and nobody is reported again.
    expect(await all(weights)).toMatchObject({ read: 900, changed: 0, risen: [] });
  });
  it("takes the figure from whoever pays, is left out or erased, and gives it back", async () => {
    await store(company(MADE)); await funnel();
    const weights = known(await score.learnFrom(site, { now: NOW }));
    await all(weights);
    const given = [...(await scores()).values()].filter(row => row.score !== null), [payer, out, gone] = given.map(row => (row as { id: string } & typeof row).id), listed = async () => new Map((await sql<{ id: string; score: number | null }>(`select a.id, ${score.scoreSql(site)} as score from frondsight.accounts a where a.site_id = 's1'`)).map(row => [row.id, row.score]));
    expect((await listed()).get(payer)).toBe(given[0].score);
    // At noon it pays: from this moment on no list shows a figure, although the night has not been there.
    await insert("events", { site_id: "s1", account_id: payer, ts: NOW, name: "invoice_paid", source: "stripe", revenue: 10, currency: "USD" });
    await sql("update frondsight.accounts set excluded = true where id = $1", [out]); await sql("delete from frondsight.accounts where id = $1", [gone]);
    expect([(await listed()).get(payer), (await listed()).get(out)]).toEqual([null, null]);
    expect(await all(weights)).toMatchObject({ changed: 2, risen: [] });
    const after = await scores();
    expect([after.get(payer), after.get(out), after.has(gone)]).toEqual([{ id: payer, score: null, score_why: null }, { id: out, score: null, score_why: null }, false]);
    await sql("update frondsight.accounts set excluded = false where id = $1", [out]);
    expect((await all(weights)).changed).toBe(1); expect((await scores()).get(out)!.score).toBe(given[1].score);
    // A subscription that costs something makes a customer, a trial and one that was a mistake do not.
    const start = new Date(NOW.getTime() - 5 * DAY), change = (id: string, monthly: number, how: string, at = start) => insert("subscription_changes", { site_id: "s1", subscription_id: id, at, monthly, how }), sub = (id: string, account: string, extra: Record<string, unknown>) => insert("subscriptions", { site_id: "s1", id, account_id: account, customer_id: id, source: "stripe", status: "active", currency: "SEK", monthly: 10, started_at: start, ...extra });
    const [real, trial, mistake] = given.slice(3, 6).map(row => (row as { id: string } & typeof row).id);
    await sub("real", real, {}); await change("real", 10, "start"); await sub("trial", trial, { status: "trial" }); await change("trial", 0, "start"); await change("trial", 10, "planned", new Date(NOW.getTime() + 5 * DAY));
    await sql("update frondsight.sites set short_days = 3 where id = 's1'"); site = { ...site, short_days: 3 };
    await sub("mistake", mistake, { status: "ended", ended_at: new Date(start.getTime() + DAY) }); await change("mistake", 10, "start"); await change("mistake", 0, "seen", new Date(start.getTime() + DAY));
    const now = await listed();
    expect([now.get(real), now.get(trial), now.get(mistake)]).toEqual([null, given[4].score, given[5].score]);
  });
  it("gives nothing to whoever began today or before anything was known, nor at an age that nobody reached", async () => {
    const weights = { ...known(learn(looksAt(company({ accounts: 4000, daily: 0.01, invites: 8, seed: 4 }).filter(row => row.age < 200)), STEPS, AT)), since: new Date(NOW.getTime() - 199 * DAY).toISOString() };
    await store([paying({ id: "today", age: 0, days: [] , events: [], did: [], people: [] }), paying({ id: "yesterday", age: 1 }), paying({ id: "older", age: 185 }), paying({ id: "before", age: 240 })]);
    await insert("accounts", { site_id: "s1", id: "nothing" });
    expect(await all(weights)).toMatchObject({ read: 5 });
    expect([...(await scores())].map(([id, row]) => [id, row.score === null])).toEqual([["before", true], ["nothing", true], ["older", true], ["today", true], ["yesterday", false]]);
  });
  it("tells of an account that comes up to the highest step, and only when it does", async () => {
    const weights = known(learnt({ accounts: 2500, daily: 0.006, invites: 8, search: 3, seed: 7 }));
    // Whatever speaks for paying, then nothing of it for a while, and then again.
    const strong: Weights = { ...weights, usual: weights.usual.map(() => -1), trust: 1, since: "2020-01-01T00:00:00.000Z", signs: [{ id: "lately", kind: "lately", bit: 17, least: 1, paid: 90, others: 10, has: 3, lacks: -3 }] };
    await store([paying({ id: "up", age: 1 })]);
    const night = (days: number) => score.scoreSome(site, strong, { now: new Date(NOW.getTime() + days * DAY) });
    expect(await night(0)).toEqual({ after: null, read: 1, changed: 1, risen: [{ id: "up", signs: ["lately"] }] });
    expect(await night(1)).toMatchObject({ changed: 0, risen: [] });
    expect(await night(10)).toMatchObject({ changed: 1, risen: [] }); expect((await scores()).get("up")).toMatchObject({ score: 1, score_why: ["-lately"] });
    await insert("events", { site_id: "s1", account_id: "up", ts: new Date(NOW.getTime() + 10 * DAY), name: "$pageview", path: "/", source: "browser" });
    expect((await night(11)).risen).toEqual([{ id: "up", signs: ["lately"] }]);
  });
  it("counts from the first event of the page or a server, and from the database only without them", async () => {
    await store([paying({ id: "a", age: 100 }), paying({ id: "b", age: 90 })]);
    await sql("update frondsight.events set source = 'sync' where account_id = 'a'");
    await insert("events", { site_id: "s1", account_id: "a", ts: new Date(NOW.getTime() - 300 * DAY), name: "invoice_paid", source: "stripe", revenue: 5, currency: "SEK" });
    const since = async () => Math.round((NOW.getTime() - new Date((await score.learnFrom(site, { now: NOW }))!.since).getTime()) / DAY);
    expect(await since()).toBe(90);
    await sql("update frondsight.events set source = 'sync' where source = 'browser'");
    expect(await since()).toBe(100);
    await sql("delete from frondsight.events");
    expect(await score.learnFrom(site, { now: NOW })).toMatchObject({ kind: "few", customers: 0, others: 0 });
  });
  it("learns from the site's own database when the tracker is new, and then judges by the database alone", async () => {
    await store(company(MADE), "sync"); await funnel();
    const people = () => sql<{ id: string }>("select id from frondsight.accounts where score is not null order by id");
    // The tracker came a week ago. Nobody who began since then has had the time to pay.
    await insert("events", { site_id: "s1", account_id: "a00001", ts: new Date(NOW.getTime() - 7 * DAY), name: "$pageview", path: "/", source: "browser" });
    const weights = known(await score.learnFrom(site, { now: NOW }));
    expect(weights).toMatchObject({ own: true }); expect(weights.signs.map(sign => sign.id)).toContain("step:3");
    await all(weights); expect((await people()).length).toBeGreaterThan(400);
    // What the browser says since then would make new accounts look busier than those it learned from.
    const [{ id }] = await sql<{ id: string }>("select id from frondsight.accounts where score = 1 and created_at < now() - interval '20 days' order by id limit 1");
    for (let day = 1; day < 8; day++) for (const name of ["invited", "step_0", "$pageview"]) await insert("events", { site_id: "s1", account_id: id, user_id: `${id}-9`, ts: new Date(NOW.getTime() - day * DAY), name, path: "/pricing", source: "browser" });
    expect(await all(weights)).toMatchObject({ changed: 0 });
    expect((await all({ ...weights, own: false })).changed).toBeGreaterThan(0);
  });
  it("says how many there are of whichever has more to tell, without reading what they did", async () => {
    await store([...Array.from({ length: 20 }, (_, i) => paying({ id: `p${i}`, age: 200, paid: 5 })), ...Array.from({ length: 9 }, (_, i) => paying({ id: `n${i}`, age: 200 })), paying({ id: "once", age: 200, paid: 0, days: [], events: [], did: [] })], "sync");
    await insert("events", { site_id: "s1", ts: new Date(NOW.getTime() - 60 * DAY), name: "$pageview", path: "/", source: "browser" });
    expect(await score.learnFrom(site, { now: NOW, forMs: 0 })).toEqual({ kind: "few", day: "2026-12-23", since: new Date("2026-06-06T08:00:00Z").toISOString(), own: true, customers: 20, others: 9, atOnce: 1 });
  });
  it("leaves what is known alone when there was no time to read enough", async () => {
    await store(company({ accounts: 300, daily: 0.02, seed: 1 }));
    expect(await score.learnFrom(site, { now: NOW, forMs: 0 })).toBeNull();
    expect(await score.learnFrom(site, { now: NOW, signal: AbortSignal.abort() })).toBeNull();
    expect(await score.learnFrom(site, { now: NOW })).toMatchObject({ kind: "same" });
  });
  it("learns nothing from accounts that are left out, that began too lately or too long ago", async () => {
    await store([...[30, 31, 200, 398].map(age => paying({ id: `in${age}`, age })), ...[5, 29, 402, 500].map(age => paying({ id: `not${age}`, age })), paying({ id: "out", age: 100 })]);
    await insert("events", { site_id: "s1", ts: new Date(NOW.getTime() - 600 * DAY), name: "$pageview", path: "/", source: "browser" });
    await sql("update frondsight.accounts set excluded = true where id = 'out'");
    // Of 30 days there is no look yet: the first is after one day, and then 30 more have to pass.
    expect(await score.learnFrom(site, { now: NOW })).toMatchObject({ kind: "few", customers: 0, others: 3 });
  });
  it("keeps the days of the site, not those of Greenwich", async () => {
    // Half past midnight in Kiritimati is still the day before in Stockholm.
    const far = { ...site, timezone: "Pacific/Kiritimati" }, begun = new Date("2026-12-10T12:00:00Z");
    await insert("accounts", { site_id: "s1", id: "a", created_at: begun });
    for (const at of ["2026-12-10T12:30:00Z", "2026-12-11T09:59:00Z", "2026-12-11T10:01:00Z"]) await insert("events", { site_id: "s1", account_id: "a", ts: new Date(at), name: "$pageview", path: "/en/pricing", source: "browser" });
    expect((await score.diaries(far, ["a"], [], { day: "2026-12-20", own: false, learning: true }))[0]).toMatchObject({ age: 9, days: [0, 1], events: [2, 1], did: [1, 1] });
    expect((await score.diaries(site, ["a"], [], { day: "2026-12-20", own: false, learning: true }))[0]).toMatchObject({ age: 10, days: [0, 1], events: [1, 2] });
  });
  it("takes the steps of the first funnel that is not switched off, without those that cannot be asked for", async () => {
    expect(await score.mainSteps("s1")).toEqual([]);
    await funnel([{ event: "later" }], { position: 2 }); await funnel([{ event: "off" }], { position: 0, off_at: NOW });
    await funnel([{ event: "signup" }, { event: "x", filters: [{ key: "n", op: "gt", value: "many" }] }, { page: "/docs/*" }], { position: 1 });
    expect(await score.mainSteps("s1")).toEqual([{ event: "signup" }, { page: "/docs/*" }]);
  });
  it("forgets every figure at once when it is switched off", async () => {
    await store([paying({ id: "a" }), paying({ id: "b" })]); await sql(`update frondsight.accounts set score = 4, score_why = '["days"]'`);
    await makeSite("s2"); await insert("accounts", { site_id: "s2", id: "c", score: 3 });
    await score.forgetScores("s1");
    expect([...(await scores()).values()].map(row => [row.score, row.score_why])).toEqual([[null, null], [null, null]]);
    expect((await sql("select score from frondsight.accounts where site_id = 's2'"))[0].score).toBe(3);
  });
  it("is on where accounts are companies, and off where they are people until somebody says so", () => {
    expect([score.scoreOn({ own_accounts: true }), score.scoreOn({ own_accounts: false }), score.scoreOn({ own_accounts: false, score: true }), score.scoreOn({ own_accounts: true, score: false }), score.scoreOn({ own_accounts: true, score: null }), score.scoreOn({})]).toEqual([true, false, true, false, true, false]);
  });
  it("works on a hosted install, where questions wait their turn", async () => {
    const undo = hostedOn();
    try { await reset(); site = await makeSite("s1"); await store(company(MADE)); await funnel(); const weights = known(await score.learnFrom(site, { now: NOW })); expect((await all(weights)).changed).toBeGreaterThan(300); } finally { undo(); }
  });
  it("says what a customer brings in the first year only from ten on, and rounds it", async () => {
    const pay = async (id: string, days: number, revenue: number) => insert("events", { site_id: "s1", account_id: id, ts: new Date(NOW.getTime() - days * DAY), name: "invoice_paid", source: "stripe", revenue, currency: "SEK" });
    for (let i = 0; i < 9; i++) { await insert("accounts", { site_id: "s1", id: `c${i}` }); await pay(`c${i}`, 500, 100); await pay(`c${i}`, 200, 50); await pay(`c${i}`, 100, 9_999); }
    expect(await score.firstYear(site, NOW)).toBeNull();
    await insert("accounts", { site_id: "s1", id: "c9" }); await pay("c9", 400, 100); await pay("c9", 390, -40);
    // Whoever became a customer less than a year ago has not had their first year yet.
    await insert("accounts", { site_id: "s1", id: "new" }); await pay("new", 100, 5_000);
    expect(await score.firstYear(site, NOW)).toBeCloseTo((9 * 150 + 60) / 10);
    expect([0, -5, 0.123, 7, 12.6, 123.4, 1_234, 98_765, NaN].map(score.about)).toEqual([0, 0, 0.12, 7, 13, 120, 1_200, 99_000, 0]);
    const tried = [{ said: 300, paid: 6 }, { said: 90, paid: 6 }, { said: 90, paid: 15 }, { said: 0, paid: 0 }, { said: 40, paid: 22 }];
    // (22 + 10 x 0.75) / 50 = 0.59, and where nothing was tried the middle of the step.
    expect([5, 4, 1].map(step => score.couldBring({ tried }, step, 141))).toEqual([83, 53, 2.8]);
    expect([score.couldBring({ tried }, 5, null), score.couldBring({ tried }, 5, 0), score.couldBring({ tried }, 5, -20)]).toEqual([null, null, null]);
  });
});

describe("what it says in words", () => {
  const sign = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: id.split(":")[0], paid: 71, others: 12, has: 1.7, lacks: -1.1, ...over }) as Weights["signs"][number];
  it("tells each sign with how many of both had it, for and against", () => {
    const signs = [sign("step:0", { kind: "step", step: { event: "invited", label: "Invited two people" } }), sign("step:1", { kind: "step", step: { page: "/docs/*" } }), sign("days", { least: 3 }), sign("lately", { least: 1 }), sign("people", { least: 2 }), sign("events", { least: 25 }), sign("prices", { least: 1 }), sign("channel:Email", { kind: "channel", channel: "Email", paid: 8, others: 17, has: -0.7, lacks: 0 })];
    const say = (...ids: string[]) => score.signsOf({ signs }, ids);
    expect(say("step:0", "-step:0", "-step:1")).toEqual([{ text: "Invited two people, as 71 of 100 who paid did and 12 of 100 others.", up: true }, { text: "Not yet: Invited two people, as 29 of 100 who paid and 88 of 100 others.", up: false }, { text: "Not yet: Viewed a page under /docs, as 29 of 100 who paid and 88 of 100 others.", up: false }]);
    expect(say("days", "-days", "lately", "-lately", "people", "-people", "events", "-events", "prices", "-prices", "channel:Email").map(({ text }) => text.split(", as")[0])).toEqual(["Came on 3 days or more", "Came on fewer than 3 days", "Was here in the last 7 days", "Was not here in the last 7 days", "Has 2 people or more", "Has fewer than 2 people", "Did 25 things or more in the first 7 days", "Did fewer than 25 things in the first 7 days", "Looked at the prices", "Has not looked at the prices", "Came by Email"]);
    expect(score.signsOf({ signs: [sign("lately", { least: 2 }), sign("prices", { least: 3 })] }, ["lately", "-lately", "prices", "-prices"]).map(({ text }) => text.split(", as")[0])).toEqual(["Was here on 2 of the last 7 days or more", "Was here on fewer than 2 of the last 7 days", "Looked at the prices on 3 days or more", "Looked at the prices on fewer than 3 days"]);
    expect(say("channel:Email")[0]).toEqual({ text: "Came by Email, as 8 of 100 who paid did and 17 of 100 others.", up: false });
    // A sign that was not learned again since then is left out, and nothing breaks.
    expect([say("gone", "-people"), score.signsOf({ signs }, null)]).toEqual([[{ text: "Has fewer than 2 people, as 29 of 100 who paid and 88 of 100 others.", up: false }], []]);
  });
  it("says why there is no figure, and how good the figures are", () => {
    const at = { account_noun: "account", timezone: ZONE }, say = (over: object, noun = "account") => score.noScoreText({ kind: "few", customers: 12, others: 1240, atOnce: 0, ...AT, ...over }, { ...at, account_noun: noun }), needs = "This begins with 30 customers and 60 accounts that did not pay. There are 12 and 1,240.";
    expect(say({}, "company")).toBe("This begins with 30 customers and 60 companies that did not pay. There are 12 and 1,240. Only companies that began 31 to 400 days ago count.");
    expect(say({ atOnce: 88 })).toBe(`${needs} 88 more paid on the day they began, when there was nothing to go by yet. Only accounts that began 31 to 400 days ago count.`);
    // In Stockholm it was the 13th already.
    expect(say({ since: "2026-03-12T23:30:00Z" })).toBe(`${needs} Only accounts that began from 13 Mar 2026 to 22 Nov 2026 count: what earlier ones did is not known, and later ones have had no time to pay.`);
    expect(say({ since: "2026-12-01T12:00:00Z" })).toBe(`${needs} Only accounts count that begin from 1 Dec 2026 on, and each once it has had a month to pay.`);
    expect(say({ kind: "same" })).toBe("What accounts do here does not tell who will pay, so none gets a figure.");
    const tried = (...steps: [number, number][]) => ({ tried: steps.map(([said, paid]) => ({ said, paid })) });
    expect(score.triedText(tried([300, 6], [90, 7], [40, 4], [0, 0], [40, 22]), at)).toBe("Tried on accounts it had not seen: of 40 it called very likely 22 paid within 30 days, of 300 it called unlikely 6.");
    expect(score.triedText(tried([1200, 0], [90, 7], [3, 1], [0, 0], [0, 0]), at)).toBe("Tried on accounts it had not seen: of 90 it called less likely 7 paid within 30 days, of 1,200 it called unlikely none.");
    expect(score.triedText(tried([2, 0], [0, 0], [3, 1], [0, 0], [0, 0]), at)).toBe("Tried on accounts it had not seen: of 3 it called possible 1 paid within 30 days, of 2 it called unlikely none.");
    expect([1, 2, 3, 4, 5].map(score.stepName)).toEqual(["Unlikely", "Less likely", "Possible", "Likely", "Very likely"]);
  });
  it("knows the same pages of prices as the suggestions of funnels", () => {
    expect(readFileSync("lib/query/suggest.ts", "utf8").match(/const PRICES = \/(.+)\/i;/)![1].replaceAll("\\/", "/")).toBe(score.PRICES);
  });
});
