import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { paid } from "../lib/chores/paid.ts";
import { runChores } from "../lib/chores/run.ts";
import { runSoon } from "../lib/chores/soon.ts";
import { forgetKept } from "../lib/core/kept.ts";
import { PAYMENTS } from "../lib/payments/names.ts";
import { stripeDue } from "../lib/stripe/run.ts";
import { hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

let off = () => {};
beforeEach(async () => { off = hostedOn(); await reset(); }); afterEach(() => off()); afterAll(stop);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const stripe = (over: object = {}, site_id = "s1") => insert("stripe_connections", { site_id, key_enc: "x", key_end: "1234", heard_at: ago(5), ok_at: ago(5), asked_at: ago(5), ...over });
const rule = (over: object = {}, site_id = "s1") => insert("alert_rules", { site_id, name: "Paid", kind: "payment", config: {}, awaits: ["$payment"], ...over });
/** The first turn of a site comes by chance within its rhythm, so it is asked for. */
const round = async () => { await runChores("quick", { chores: [paid], fresh: true }); await sql("update frondsight.chores set next_at = now() where id = 'paid'"); forgetKept("s1"); await runChores("quick", { chores: [paid], fresh: true }); };

describe("whoever wants to hear of a payment", () => {
  it("has Stripe and the other companies asked every five minutes", async () => {
    await makeSite("s1", { workspace_id: await workspaceIn("open") }); await stripe(); await insert("payment_connections", { site_id: "s1", provider: "polar", key_enc: "x", key_end: "1234", asked_at: ago(5), ok_at: ago(5), heard_at: ago(5) }); await runSoon(PAYMENTS, "s1"); await sql("update frondsight.chores set next_at = now() + interval '20 minutes'");
    const now = async () => [await stripeDue("s1"), (await sql("select asked_at is null as due from frondsight.payment_connections"))[0].due, (await sql("select next_at <= now() as due from frondsight.chores where id = $1", [PAYMENTS]))[0].due];
    await round(); expect(await now()).toEqual([false, false, false]); await rule(); await round(); expect(await now()).toEqual([true, true, true]);
  });
  it("is somebody with an alert that is on and about money", async () => {
    const workspace_id = await workspaceIn("open"), sites = async () => (await sql(`select distinct site_id from (${paid.sites}) x order by 1`)).map(row => row.site_id);
    for (const [id, over] of Object.entries({ a: {}, b: { enabled: false }, c: { kind: "event", awaits: ["signup"] }, d: { kind: "event", awaits: ["refund"] }, e: { kind: "trial", awaits: [] }, g: { kind: "event", awaits: ["paid"] }, h: { kind: "event", awaits: ["trial_converted"] } })) { await makeSite(id, { workspace_id }); await stripe({}, id); await rule(over, id); }
    await makeSite("f", { workspace_id }); await rule({}, "f"); expect(await sites()).toEqual(["a", "d", "g", "h"]);
  });
});
