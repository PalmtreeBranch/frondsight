import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { siteById } from "../lib/core/sites.ts";
import { tx } from "../lib/core/db.ts";
import { forget } from "../lib/ingest/erase.ts";
import { readAgain } from "../lib/payments/again.ts";
import { askProviderSoon, connectProvider, providerStates } from "../lib/payments/connect.ts";
import { keyOf } from "../lib/payments/common.ts";
import { hear, readProviders } from "../lib/payments/read.ts";
import { providerBy } from "../lib/payments/all.ts";
import type { Other } from "../lib/payments/types.ts";
import { FAKES, FakePolar, type FakeProvider } from "./fake-providers.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { asItIs, expectCounted } from "./recount.ts";

/* Everything of a provider is read once more: by itself after an update that counts some of it in another way, and when somebody asks for it. */

const DAY = 86_400_000;
let shop: FakeProvider, workspace: string, ann: string, off: () => void;
beforeEach(async () => {
  await reset(); off = hostedOn(); workspace = await workspaceIn("active", { created_at: new Date(Date.now() - 800 * DAY), trial_ends_at: new Date(Date.now() - 780 * DAY) }); await makeSite("s1", { workspace_id: workspace, currency: "EUR" });
  ann = (await makeMember("ann@example.com", "admin", workspace)).id;
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => shop.instead(url) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation(() => {});
});
afterEach(async () => { try { await expectCounted(workspace); } finally { vi.useRealTimers(); vi.restoreAllMocks(); off(); await shop.stop(); } });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

const begin = async (provider: Other) => { await connectProvider("s1", provider, shop.given, ann, "http://localhost:3000"); await read(); };
const turn = async (now = new Date()) => readProviders((await siteById("s1"))!, { signal: new AbortController().signal, now });
async function read(now = new Date()) { for (let turns = 0; ; turns++) { const answer = await turn(now); if (answer.again || turns > 60) return answer; } }
/** One turn whose time is over as soon as so many questions were asked. */
async function short(questions = 1) { const from = shop.asked.length, clock = vi.spyOn(performance, "now").mockImplementation(() => (shop.asked.length - from >= questions ? 1e12 : 0)); try { return await turn(); } finally { clock.mockRestore(); } }
const state = async () => (await providerStates((await siteById("s1"))!))[0];
const lines = () => sql("select dedupe_key as key, ts, name, source, account_id, user_id, revenue, currency, props from frondsight.events order by ts, dedupe_key"), plans = () => sql("select id, account_id, customer_id, plan, status, monthly, currency, started_at, trial_ends_at, canceled_at, ended_at, props, lasting from frondsight.subscriptions order by id"), worth = () => sql("select subscription_id, at, monthly, plan, how from frondsight.subscription_changes order by subscription_id, at");
const all = async () => ({ lines: await lines(), plans: await plans(), worth: await worth(), accounts: await sql("select id, channel, first_seen_at from frondsight.accounts order by id") });

describe.each(Object.keys(FAKES) as Other[])("%s", provider => {
  it("puts right what an older version wrote, and counts nothing twice", async () => {
    shop = await new FAKES[provider]().start(); const first = Date.now() - 40 * DAY, sold = shop.sell(5, first, DAY); shop.giveBack(sold[1], first + 3 * DAY); await begin(provider); const right = await all(); expect(right.lines.length).toBeGreaterThan(6);
    // The version before this one lost the names of what was sold. Here a refund also knows nothing but its payment, and a first payment was taken for another one.
    await sql("update frondsight.events set props = props - 'plan' - 'product'"); await sql("update frondsight.events set props = props || '{\"reason\": \"renewal\"}' where props ->> 'reason' = 'new'"); await sql("update frondsight.events set props = jsonb_build_object('payment', props ->> 'payment') where name = 'refund'");
    await sql("update frondsight.subscriptions set plan = null"); await sql("update frondsight.subscription_changes set plan = null"); await sql("update frondsight.payment_connections set again_at = now() - interval '1 minute', asked_at = null"); await asItIs(workspace);
    await read(); expect(await all()).toEqual(right); expect(await state()).toMatchObject({ reading: false, again: false, error: null });
    // Once is enough.
    const [row] = await sql("select again_at, stage, counts from frondsight.payment_connections"); expect(row).toMatchObject({ again_at: null, stage: null }); expect(Object.keys(row.counts)).not.toEqual(expect.arrayContaining(["news"]));
    shop.asked.length = 0; await sql("update frondsight.payment_connections set asked_at = null"); await read(); expect(await all()).toEqual(right);
  }, 30_000);

  it("keeps out what somebody ignored, and shows what is new before it is through", async () => {
    shop = await new FAKES[provider](false).start(); const first = Date.now() - 60 * DAY, sold = shop.sell(250, first, DAY / 6); await begin(provider); expect((await lines()).length).toBe(250);
    const key = keyOf(provider, sold[7]); await sql("delete from frondsight.events where dedupe_key = $1", [key]); await tx(db => forget(db, "s1", "payment" as never, [key])); await asItIs(workspace);
    await readAgain("s1", provider); await expect(readAgain("s1", "nobody")).rejects.toThrow("There is no payment provider by that name.");
    const late = shop.sold(900, Date.now() - 1_000), here = async (id: string) => (await lines()).some(line => line.key === keyOf(provider, id));
    for (let turns = 0; !(await here(late)); turns++) { expect(turns).toBeLessThan(9); await short(); } expect(await state()).toMatchObject({ again: true, reading: false, payments: 250 });
    await expect(readAgain("s1", provider)).rejects.toThrow(/is being read right now/);
    // Another one within the minute is not asked for at once, unless somebody presses the button.
    await short(9); if ((await state()).again) { const later = shop.sold(901, Date.now()); await sql("update frondsight.payment_connections set asked_at = null"); await short(9); expect(await here(later)).toBe(true); } else shop.sold(901, Date.now());
    await read(); await askProviderSoon("s1", provider); await read(); expect((await lines()).length).toBe(251); expect(await here(sold[7])).toBe(false); expect(await state()).toMatchObject({ again: false, payments: 251 });
    await expect(readAgain("s1", provider)).rejects.toThrow(/was read again within the last hour\. The next time is possible at \d\d:\d\d\.$/); await readAgain("s1", provider, new Date(Date.now() + 61 * 60_000));
  }, 30_000);
});

describe("the once after the update", () => {
  it("does not come at the same moment for everybody, and not at all for a new connection", async () => {
    shop = await new FakePolar(false).start(); await makeSite("s2", { workspace_id: workspace }); await connectProvider("s2", "polar", shop.given, ann, "http://localhost:3000"); expect(await sql("select again_at from frondsight.payment_connections")).toEqual([{ again_at: null }]);
    // Rows that were there before have the default of the new column.
    await sql("update frondsight.payment_connections set again_at = default"); await connectProvider("s1", "polar", shop.given, ann, "http://localhost:3000"); await sql("update frondsight.payment_connections set again_at = default");
    const times = (await sql("select again_at from frondsight.payment_connections")).map(row => row.again_at.getTime()); expect(times[0]).not.toBe(times[1]); for (const time of times) { expect(time).toBeGreaterThan(Date.now() - 60_000); expect(time).toBeLessThan(Date.now() + DAY); }
  });
  it("waits until a first reading is through", async () => {
    shop = await new FakePolar(false).start(); shop.sell(250, Date.now() - 60 * DAY, DAY / 6); await connectProvider("s1", "polar", shop.given, ann, "http://localhost:3000"); await short(); await sql("update frondsight.payment_connections set again_at = now()");
    await short(); expect(await state()).toMatchObject({ reading: true, again: false }); await read(); expect(await state()).toMatchObject({ reading: false, payments: 250 }); await sql("update frondsight.payment_connections set asked_at = null"); await short(); expect(await state()).toMatchObject({ reading: false, again: true });
    await read(); expect((await lines()).length).toBe(250);
  });
});

describe("a new key", () => {
  it("that may read more than the old one has the past read once more", async () => {
    shop = await new FakePolar().start(); await begin("polar"); const before = await all(); expect(await state()).toMatchObject({ without: [] }); await sql("update frondsight.payment_connections set without = array['Money that a buyer took back is not taken off here.']");
    await connectProvider("s1", "polar", shop.given, ann, "http://localhost:3000"); expect((await sql("select again_at is not null as again, stage from frondsight.payment_connections"))[0]).toEqual({ again: true, stage: null }); await read(); expect(await all()).toEqual(before); expect(await state()).toMatchObject({ again: false, without: [] });
  });
});
