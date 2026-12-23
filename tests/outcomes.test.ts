import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { tx } from "../lib/core/db.ts";
import type { Site } from "../lib/core/sites.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription } from "../lib/ingest/subscriptions.ts";
import { productTotals } from "../lib/query/accounts.ts";
import { isSourceBy, sourceReport, UNKNOWN } from "../lib/query/attribution.ts";
import { DIMENSIONS, type Filters } from "../lib/query/filters.ts";
import { broughtBy, FIGURES, listRows, outcomes, type Outcome } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown, isOptional, webOverview, type BreakdownKey } from "../lib/query/web.ts";

beforeEach(reset);
afterAll(stop);
const NOW = at("2026-12-22T12:00:00Z"), DAY = 86_400_000, range = resolveRange({ range: "30d" }, "Europe/Stockholm", NOW), KEYS = [...Object.keys(DIMENSIONS), "page", "event"] as BreakdownKey[];
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
/** What is left after counting parts of things: 0.1 + 0.2 is not 0.3 to a computer. */
const round = (row: Partial<Outcome> | undefined) => Object.fromEntries(FIGURES.map(figure => [figure, Math.round((row?.[figure] ?? 0) * 1_000) / 1_000 + 0])) as Outcome;

/** A few dozen people who come, come back, sign up in every way there is, ask for things, pay and get money back. The same `seed` makes the same people. */
async function crowd(seed: number, people = 36): Promise<Site> {
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, one = <T>(...list: T[]) => list[Math.floor(random() * list.length)], often = (share: number) => random() < share;
  const site = await makeSite(), said = { newsletter: { utm_source: "newsletter", utm_medium: "email" }, spring: { utm_source: "newsletter", utm_medium: "email", utm_campaign: "spring" }, ad: { utm_source: "linkedin", utm_medium: "cpc", utm_campaign: "spring", utm_content: "blue" } };
  const paid = (accountId: string | undefined, when: number, revenue: number) => recordServerEvents(site, [{ event: revenue < 0 ? "refund" : "paid", ...(accountId ? { accountId } : {}), revenue, timestamp: new Date(when).toISOString() }], NOW);
  for (let n = 0; n < people; n++) {
    const vid = `visitor${String(n).padStart(3, "0")}xxxxxxxxxx`, id = `org${n}`, ua = one(UA, PHONE, WINDOWS), visits = Array.from({ length: Math.floor(random() * 5) }, () => +NOW - Math.ceil(random() * 45 * DAY)).sort((a, b) => a - b), signs = often(.6) ? Math.floor(random() * (visits.length || 1)) : -1;
    let born = 0;
    for (const [i, start] of visits.entries()) {
      const source = one<Record<string, string>>({}, {}, { r: "https://www.google.com" }, { r: "https://chatgpt.com" }, { r: "https://blog.example" }, { us: "newsletter", um: "email" }, { us: "newsletter", um: "email", uc: "spring" }, { us: "linkedin", um: "cpc", uc: one("spring", "autumn"), un: "blue" });
      const pages = Array.from({ length: 1 + Math.floor(random() * 3) }, () => one("/", "/pricing", "/blog", "/blog/a", "/docs")), known = signs >= 0 && i > signs ? { aid: id, uid: `u${n}` } : {};
      const hit = (minute: number, extra: Record<string, unknown>) => recordBrowserHit(site, { u: `https://x.se${pages[0]}`, vid, ...known, ...extra } as any, from("1.2.3.4", ua), new Date(start + minute * 60_000));
      for (const [k, page] of pages.entries()) await hit(k, { n: "$pageview", u: `https://x.se${page}`, ...(k ? {} : source) });
      if (often(.4)) await hit(4, { n: one("demo", "scrolled") });
      if (often(.15)) await hit(5, { n: "lead", p: { kind: "Demo request" } });
      if (i === signs) { born = start + 6 * 60_000; await hit(6, { n: "$pageview", u: "https://x.se/signup", aid: id, uid: `u${n}` }); }
    }
    // Some sign up on a server that has never seen a visit of theirs.
    if (signs >= 0 && !born) born = +NOW - Math.ceil(random() * 40 * DAY);
    if (born) await recordIdentify(site, { accountId: id, accountCreatedAt: new Date(born).toISOString(), ...(often(.4) ? { attribution: one(said.newsletter, said.spring, said.ad, { utm_source: "acme", utm_medium: "affiliate" }) } : {}) }, NOW);
    else if (often(.2)) await paid(id, +NOW - random() * 40 * DAY, 30);
    if (born && often(.7)) { const first = born + random() * Math.max(0, +NOW - born - DAY); await paid(id, first, one(100, 250, 990)); if (often(.5)) await paid(id, first + (+NOW - first) / 2, 100); if (often(.3)) await paid(id, +NOW - 60_000, -40); }
    else if (born && often(.5)) await tx(db => saveSubscription(db, site.id, { id: `sub${n}`, source: "server", accountId: id, plan: "Pro", status: "active", currency: "SEK", monthly: 490, startedAt: new Date(born + 60_000), byDates: true }, NOW, NOW));
    if (often(.2)) await recordLeads(site, [{ id: `call${n}`, kind: "Phone call", timestamp: +NOW - Math.ceil(random() * 40 * DAY), ...(born && often(.6) ? { accountId: id } : {}), ...(often(.5) ? { attribution: one(said.newsletter, said.ad) } : {}) }], NOW);
  }
  await paid(undefined, +NOW - 3 * DAY, 77);
  await sql("update frondsight.accounts set excluded = true where id = 'org1'");
  // A visit that began in a certain minute came from a certain country, so a country says nothing about the person.
  await sql("update frondsight.sessions set country = (array['SE', 'NO', 'DE', null])[1 + extract(minute from started_at)::int % 4]");
  return site;
}

describe("what visits brought", () => {
  it("is what the other reports say", async () => {
    const site = await crowd(11), all = await outcomes(site, range, { by: KEYS, goal: "demo" }), product = await productTotals(site, range.from, range.to);
    expect(round(all.totals)).toMatchObject({ leads: product.leads, signups: product.created, revenue: product.revenue }); for (const figure of FIGURES) expect([figure, all.totals[figure] > 0]).toEqual([figure, true]);
    expect(round(await outcomes(site, range, { goal: "demo" }).then(alone => alone.totals))).toEqual(round(all.totals));
    // The same in two steps, for a page that shows its figures first.
    const { figures, lists } = broughtBy(site, range, { by: KEYS, goal: "demo" }), first = await figures; expect([round(first.totals), first.points]).toEqual([round(all.totals), all.points]); expect((await lists).by).toEqual(all.by);
    for (const by of KEYS) {
      if (!isSourceBy(by)) continue;
      const sources = await sourceReport(site, range, { by, goal: "demo" }), rows = all.by.get(by)!;
      expect(round(sources.totals)).toEqual(round(all.totals));
      for (const row of sources.rows) expect([by, row.value, round(rows.get(row.value))]).toEqual([by, row.value, round(row)]);
      expect([...rows.keys()].filter(value => !sources.rows.some(row => row.value === value))).toEqual([]);
    }
    for (const filters of [{ channel: "Email" }, { "country.not": "SE", device: "Desktop" }] as Filters[]) expect(round((await outcomes(site, range, { filters, goal: "demo" })).totals)).toEqual(round((await sourceReport(site, range, { filters, goal: "demo" })).totals));
  });
  it("adds up over time", async () => {
    const site = await crowd(12), { totals, points } = await outcomes(site, range), labels = (await webOverview(site, range)).series.map(point => point.at);
    for (const key of [...FIGURES, "fresh", "repeat", "refunds"] as const) expect([key, [...points.values()].reduce((sum, point) => sum + point[key], 0)]).toEqual([key, expect.closeTo(totals[key], 6)]);
    expect([...points.keys()].filter(label => !labels.includes(label))).toEqual([]);
    expect(totals.fresh + totals.repeat + totals.refunds).toBeCloseTo(totals.revenue, 6); expect([totals.fresh > 0, totals.repeat > 0, totals.refunds < 0]).toEqual([true, true, true]);
  });
  it("says for a row what the whole report says once it is narrowed to that row", async () => {
    const site = await crowd(13), narrowed: Filters[] = [{}, { channel: ["Email", "Direct"] }, { "utm_campaign.not": "spring" }, { "country.not": "SE", "page.has": "blog" }];
    for (const filters of narrowed) {
      const { by } = await outcomes(site, range, { by: KEYS, filters, goal: "demo" });
      for (const key of KEYS) for (const [value, brought] of by.get(key)!) {
        if (value === UNKNOWN) continue;
        // With the filter of the same name set already, a click replaces it.
        const { totals } = await outcomes(site, range, { filters: { ...filters, [key]: value }, goal: "demo" });
        if (!(key in filters)) expect([filters, key, value, round(brought)]).toEqual([filters, key, value, round(totals)]);
      }
    }
  });
  it("gives a row to everything that brought the most of something, and says how many visitors it had", async () => {
    const site = await crowd(14), { by } = await outcomes(site, range, { by: KEYS });
    for (const key of KEYS) {
      const brought = by.get(key)!, rows = await listRows(site, range, key, { limit: 2, brought }), values = rows.map(row => row.value), most = await breakdown(site, range, key, {}, 2);
      expect(rows.slice(0, most.length).map(({ brought: _, ...row }) => row)).toEqual(most); expect(new Set(values).size).toBe(values.length); if (values.includes(UNKNOWN)) expect(values.at(-1)).toBe(UNKNOWN);
      for (const figure of FIGURES) {
        const best = [...brought].filter(([value, row]) => value !== UNKNOWN && row[figure] > 0 && !(value === "(none)" && isOptional(key))).sort((a, b) => b[1][figure] - a[1][figure]);
        if (best.length) expect([key, figure, Math.max(...rows.filter(row => row.value !== UNKNOWN).map(row => row.brought![figure]))]).toEqual([key, figure, best[0][1][figure]]);
      }
      for (const row of rows) if (row.value !== UNKNOWN) expect([key, row.value, row.visitors]).toEqual([key, row.value, (await webOverview(site, range, { [key]: row.value })).totals.visitors]);
    }
  });
});
