import { afterAll, beforeEach, expect, it } from "vitest";
import { hostedOn, inDays, insert, makeSite, reset, stop, workspaceIn } from "./helpers.ts";
import { monthOf } from "../lib/billing/month.ts";
import { planView } from "../lib/billing/plan-view.ts";
import { one } from "../lib/core/db.ts";
import { countUsage, EVENT_BYTES, refusal, usageOf, written } from "../lib/usage/meter.ts";
import { ceilingIn, standingOf, WORKSPACE, type WorkspaceRow } from "../lib/workspace/standing.ts";

let off: () => void;
beforeEach(async () => { await reset(); off?.(); off = hostedOn({ BILLING_STRIPE_KEY: "sk_test_fake" }); });
afterAll(async () => { off?.(); await stop(); });

/** What `month.ts` says on the Plan tab, against what `refusal` in `meter.ts` does. */
it("says of a month what the meter does with it", async () => {
  const states: [string, () => Promise<string>][] = [
    ["trial", () => workspaceIn("trial")], ["trial lifted", () => workspaceIn("trial", { lifted_until: inDays(3) })],
    ["starter", () => workspaceIn("active", { trial_ends_at: inDays(-90), created_at: inDays(-100) }, { plan: "starter", events: 100_000 })],
    ["starter just after the trial", () => workspaceIn("active", { trial_ends_at: new Date() }, { plan: "starter", events: 100_000 })],
    ["growth", () => workspaceIn("active", { trial_ends_at: inDays(-90), created_at: inDays(-100) }, { plan: "growth", events: 500_000 })],
    ["growth lifted", () => workspaceIn("active", { lifted_until: inDays(3), trial_ends_at: inDays(-90), created_at: inDays(-100) }, { plan: "growth", events: 500_000 })],
    ["another size", () => workspaceIn("active", { trial_ends_at: inDays(-90), created_at: inDays(-100) }, { plan: "scale", events: 1_234_567 })],
    // Their servers have three times the plan and browsers more, so these go further up.
    ["starter in the month of a launch", () => workspaceIn("active", { trial_ends_at: inDays(-90), created_at: inDays(-100), self_lifted_at: new Date() }, { plan: "starter", events: 100_000 })],
    ["growth in the month of a launch", () => workspaceIn("active", { trial_ends_at: inDays(-90), created_at: inDays(-100), self_lifted_at: new Date() }, { plan: "growth", events: 500_000 })],
    ["past due", () => workspaceIn("past_due", { trial_ends_at: inDays(-90), created_at: inDays(-100) })], ["ended", () => workspaceIn("ended")],
  ];
  let compared = 0; const seen = new Set<string>();
  for (const [name, make] of states) {
    for (const factor of [0, .05, .5, .999999, 1, 1.5, ...(name.endsWith("launch") ? [3.3, 3.34] : [])]) for (const share of [0, .4, 1]) for (const size of ["small", "large", "huge from browsers", "huge from servers"]) {
      const workspace = await make(), now = new Date(), row = (await one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [workspace]))!, stands = standingOf(row, row, true, now), ceiling = ceilingIn(stands, row, now.toISOString().slice(0, 7))!;
      const site = await makeSite(`s${++compared}`, { workspace_id: workspace }), events = Math.floor(ceiling * factor), browser = Math.floor(events * share);
      const [bytes, browserBytes] = size === "small" ? [events * 100, browser * 100] : size === "large" ? [events * EVENT_BYTES + 1, browser * EVENT_BYTES] : size === "huge from browsers" ? [ceiling * EVENT_BYTES, ceiling * EVENT_BYTES - 5] : [ceiling * EVENT_BYTES + 5, 5];
      countUsage(workspace, now, { events, browser, bytes, browserBytes }); await written(true);
      const month = monthOf(stands, row, await usageOf(workspace, now))!, page = await refusal(site as any, "browser", now), key = await refusal(site as any, "key", now), where = `${name} ${factor} ${share} ${size}: ${month.text}`;
      expect([where, page?.reason]).toEqual([where, month.full ? "full" : undefined]);
      expect([where, key?.reason]).toEqual([where, month.stopped ? "full" : undefined]);
      expect([where, /Nothing more is taken in|What your servers send and what is read from your databases is turned away/.test(month.text)]).toEqual([where, month.stopped]);
      expect([where, /Nothing more is taken in|Visits are turned away/.test(month.text)]).toEqual([where, month.full]);
      expect((await planView(workspace, "admin")).month!.text).toBe(month.text);
      seen.add(`${month.over} ${month.full} ${!!key}`);
    }
  }
  // Every way in which a month can stand came up: over the plan, turned away in the browser only, turned away from servers only, turned away altogether.
  expect([compared, [...seen].sort()]).toEqual([840, ["false false false", "false true false", "false true true", "true false false", "true false true", "true true false", "true true true"]]);
}, 600_000);
