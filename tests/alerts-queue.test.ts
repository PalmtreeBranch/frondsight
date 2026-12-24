import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PAYMENT } from "../lib/alerts/kinds.ts";
import { names, waits } from "../lib/alerts/queue.ts";
import { tx } from "../lib/core/db.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { insertEvent } from "../lib/ingest/event.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";

beforeEach(reset);
afterAll(stop);

const waiting = async () => (await sql("select e.name, e.account_id, q.key, q.done_at is null as open from frondsight.alert_queue q join frondsight.events e on e.id = q.event_id order by q.id")).map(row => [row.name, row.account_id, row.key, row.open]);
const rule = async (awaits: string[], over = {}) => { await insert("alert_rules", { site_id: "s1", name: "x", kind: "event", config: "{}", awaits, ...over }); forgetSite("s1"); return (await siteById("s1", true))!; };
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

describe("what waits for an alert", () => {
  it("is what a rule that is on has named, and nothing that has lost its news", async () => {
    const plain = await makeSite(); expect(plain.awaited).toEqual([]);
    await recordServerEvents(plain, [{ event: "signup", accountId: "a" }]); expect(await waiting()).toEqual([]);
    await rule(["order"], { enabled: false }); const site = await rule(["signup", PAYMENT]); expect(site.awaited.sort()).toEqual([PAYMENT, "signup"]);
    await recordServerEvents(site, [["signup", 0], ["login", 0], ["order", 0], ["paid", 0, 5], ["free", 0, 0], ["signup", 25]].map(([event, hours, revenue]) => ({ event, accountId: `b${hours}`, timestamp: ago(hours as number).toISOString(), revenue })) as never);
    expect((await waiting()).map(row => row.slice(0, 2))).toEqual([["signup", "b0"], ["paid", "b0"]]);
  });
  it("stands there once, however often it is told, and again when it was written anew", async () => {
    await makeSite(); const site = await rule(["signup", "lead"]), told = { event: "signup", accountId: "a", id: "e1", timestamp: ago(1).toISOString() };
    await recordServerEvents(site, [told]); await recordServerEvents(site, [told]); expect(await waiting()).toHaveLength(1);
    await sql("update frondsight.alert_queue set done_at = now()");
    const again = (replace: boolean) => tx(db => insertEvent(db, { siteId: "s1", ts: ago(1), name: "signup", source: "server", accountId: "b", dedupe: "s:e1" } as never, replace));
    await again(false); expect((await waiting()).map(row => row[3])).toEqual([false]);
    // A lead that gets its account later comes once more, under the name it has here, also when your server gives it another id.
    await recordLeads(site, [{ id: "l1", kind: "Demo", timestamp: ago(1).toISOString(), userId: "u1" }] as never); await sql("update frondsight.alert_queue set done_at = now()");
    await recordLeads(site, [{ id: "l1", accountId: "acme" }] as never); expect((await waiting()).filter(row => row[0] === "lead")).toEqual([["lead", "acme", "l:s:l1", true]]);
  });
  it("knows a page by its path and by a star, and asks the database when nobody has looked the site up", async () => {
    for (const [awaited, path, fits] of [[["/pricing"], "/pricing", true], [["/pricing"], "/pricing/eu", false], [["/docs/*"], "/docs", true], [["/docs/*"], "/docs/a/b", true], [["/docs/*"], "/docsy", false], [["/*"], "/", true], [["/a*"], "/about", true]] as const) expect([awaited, path, names(awaited, { name: "$pageview", path })]).toEqual([awaited, path, fits]);
    expect(names(["/pricing"], { name: "signup", path: "/pricing" })).toBe(false); expect(names([PAYMENT], { name: "refund", revenue: -5 })).toBe(true);
    // A word such as Paid can mean whatever has an amount, and a trial that went on to pay is a subscription that began.
    for (const word of ["paid", "renewed", "refunded"]) expect([names([word], { name: "invoice_paid", revenue: 49 }), names([word], { name: "invoice_paid" }), names([word], { name: word })], word).toEqual([true, false, true]);
    expect([names(["trial_converted"], { name: "subscription_started" }), names(["trial_converted"], { name: "invoice_paid", revenue: 49 }), names(["subscription_started"], { name: "trial_converted" })]).toEqual([true, false, false]);
    await makeSite(); await rule(["signup"]); forgetSite("s1");
    await tx(async db => { await db.query("insert into frondsight.events (site_id, ts, name, source) values ('s1', now(), 'signup', 'server')"); await waits(db, { siteId: "s1", name: "signup", ts: new Date() }); }); expect(await waiting()).toEqual([["signup", null, null, true]]);
  });
});
