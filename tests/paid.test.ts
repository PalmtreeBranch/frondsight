import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { paid } from "../lib/chores/paid.ts";
import { runChores } from "../lib/chores/run.ts";
import { runSoon } from "../lib/chores/soon.ts";
import { stripeDue } from "../lib/stripe/run.ts";
import { hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

let off = () => {};
beforeEach(async () => { off = hostedOn(); await reset(); }); afterEach(() => off()); afterAll(stop);
const MINUTE = 60_000, ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);
const since = async (table: string, site = "s1") => { const [row] = await sql<{ asked_at: Date | null }>(`select asked_at from frondsight.${table} where site_id = $1`, [site]); return row.asked_at && Math.round((Date.now() - row.asked_at.getTime()) / MINUTE); };
const stripe = (over: object = {}, site_id = "s1") => insert("stripe_connections", { site_id, key_enc: "x", key_end: "1234", heard_at: ago(5), ok_at: ago(5), asked_at: ago(5), ...over });
const rule = (over: object = {}, site_id = "s1") => insert("alert_rules", { site_id, name: "Paid", kind: "payment", config: {}, awaits: ["$payment"], ...over });
/** The first turn of a site comes by chance within its rhythm, so it is asked for. */
const round = async (...sites: string[]) => { await runChores("quick", { chores: [paid], fresh: true }); for (const site of sites.length ? sites : ["s1"]) await sql("update frondsight.chores set next_at = now() where id = 'paid' and site_id = $1", [site]); await runChores("quick", { chores: [paid], fresh: true }); };

describe("whoever wants to hear of a payment", () => {
  it("has Stripe asked every five minutes, but gets nowhere before those who waited longer", async () => {
    await makeSite("s1", { workspace_id: await workspaceIn("open") }); await stripe(); expect(await stripeDue("s1")).toBe(false); await round(); expect(await since("stripe_connections")).toBe(5);
    await rule(); await round(); expect(await since("stripe_connections")).toBe(30); expect(await stripeDue("s1")).toBe(true);
    // Nobody had time for it yet, and it does not move further ahead each time.
    await sql("update frondsight.stripe_connections set asked_at = asked_at - interval '5 minutes'"); await round(); expect(await since("stripe_connections")).toBe(35);
    // It was asked a moment ago, it does not answer, it reads the past, or it has its turn anyway.
    for (const [over, stays] of [[{ asked_at: ago(1), error: null, stage: null }, 1], [{ asked_at: ago(12), error: "No", stage: null }, 12], [{ asked_at: ago(12), error: null, stage: "invoices" }, 12], [{ asked_at: null, error: null, stage: null }, null]] as const) {
      await sql("update frondsight.stripe_connections set asked_at = $1, error = $2, stage = $3", [over.asked_at, over.error, over.stage]); await round(); expect(await since("stripe_connections"), JSON.stringify(over)).toBe(stays);
    }
  });
  it("has the other companies asked too, unless they tell it by themselves", async () => {
    const workspace_id = await workspaceIn("open"); for (const id of ["s1", "s2", "s3"]) { await makeSite(id, { workspace_id }); await rule({ kind: "trial", awaits: ["trial_started"] }, id); await runSoon("payments", id); }
    await sql("update frondsight.chores set next_at = now() + interval '20 minutes'"); await sql("update frondsight.chores set failed = 3 where site_id = 's3'"); const polar = (site_id: string, over: object = {}) => insert("payment_connections", { site_id, provider: "polar", key_enc: "x", key_end: "1234", asked_at: ago(6), ok_at: ago(6), heard_at: ago(2), ...over });
    await polar("s1"); await polar("s2", { counts: { messages: 4 } }); await polar("s3"); const waits = async () => (await sql<{ site_id: string; soon: boolean }>("select site_id, next_at <= now() as soon from frondsight.chores where id = 'payments' order by site_id")).filter(row => row.soon).map(row => row.site_id);
    await round("s1", "s2", "s3"); expect([await since("payment_connections", "s1"), await since("payment_connections", "s2"), await since("payment_connections", "s3")]).toEqual([30, 6, 30]); expect(await waits()).toEqual(["s1"]);
    // The last message is two days old, so perhaps none come any more.
    await sql("update frondsight.payment_connections set heard_at = now() - interval '2 days' where site_id = 's2'"); await round("s2"); expect(await since("payment_connections", "s2")).toBe(30); expect(await waits()).toEqual(["s1", "s2"]);
  });
  it("is somebody with an alert that is on and about money", async () => {
    const workspace_id = await workspaceIn("open"), sites = async () => (await sql(`select distinct site_id from (${paid.sites}) x order by 1`)).map(row => row.site_id);
    for (const [id, over] of Object.entries({ a: {}, b: { enabled: false }, c: { kind: "event", awaits: ["signup"] }, d: { kind: "event", awaits: ["refund"] }, e: { kind: "trial", awaits: [] } })) { await makeSite(id, { workspace_id }); await stripe({}, id); await rule(over, id); }
    await makeSite("f", { workspace_id }); await rule({}, "f"); expect(await sites()).toEqual(["a", "d"]);
  });
});
