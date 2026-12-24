import { afterAll, beforeAll, expect, it } from "vitest";
import { hostedOn, makeSite, reset, sql, stop } from "./helpers.ts";
import type { Site } from "../lib/core/sites.ts";
import { addFunnel, changeFunnel, deleteFunnel, orderFunnels, switchFunnel } from "../lib/funnels.ts";

/** Several people and programs at the same funnels in the same moment. Whoever comes too late hears it, and the list stays whole. */
let site: Site; beforeAll(async () => { await reset(); site = await makeSite("s1"); }); afterAll(stop);
const one = (name: string) => ({ name, entity: "account", ordering: "sequential", window_hours: 24, steps: [{ event: "came" }, { event: "stayed" }] }), list = () => sql<{ id: string; name: string; position: number }>("select id, name, position from frondsight.funnels where site_id = 's1' order by position, created_at");
it("stays whole while several people order, delete, switch and add funnels at once", async () => {
  for (let i = 0; i < 8; i++) await addFunnel(site, one(`First ${i}`));
  for (let round = 0; round < 12; round++) {
    const ids = (await list()).map(({ id }) => id), mixed = (by: number) => ids.map((_, i) => ids[(i * by) % ids.length]);
    const done = await Promise.allSettled([orderFunnels(site, mixed(3)), orderFunnels(site, mixed(5)), deleteFunnel(site, ids[0]), deleteFunnel(site, ids[0]), addFunnel(site, one(`Next ${round}`), { once: true }), addFunnel(site, one(`Next ${round}`), { once: true }), switchFunnel(site, ids[1], false), changeFunnel(site, ids[2], one(`Changed ${round}`))]);
    for (const said of done.flatMap(one => (one.status === "rejected" ? [(one.reason as Error).message] : []))) expect(said).toMatch(/no longer exists|There is a funnel called/);
    const now = await list(); expect(now).toHaveLength(8); expect(now.filter(({ name }) => name === `Next ${round}`)).toHaveLength(1);
    expect(new Set(now.map(({ position }) => position)).size, `round ${round}: ${now.map(({ position }) => position)}`).toBe(8);
  }
});
it("gives the last place on a service to one of those who want it, and has no end on an install of one's own", async () => {
  await sql("delete from frondsight.funnels"); for (let n = 0; n < 101; n++) await addFunnel(site, one(`More ${n}`)); await sql("delete from frondsight.funnels where name in ('More 0', 'More 1')");
  const off = hostedOn(); try { const last = await Promise.allSettled([1, 2, 3].map(n => addFunnel(site, one(`Last ${n}`)))); expect(last.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected", "rejected"]); expect(await list()).toHaveLength(100); } finally { off(); }
});
