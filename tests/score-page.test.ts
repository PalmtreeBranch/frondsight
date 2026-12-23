import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Account from "../app/[site]/accounts/[id]/page.tsx";
import Accounts from "../app/[site]/accounts/page.tsx";
import Settings from "../app/[site]/settings/page.tsx";
import { GET as EXPORT } from "../app/api/app/[site]/export/route.ts";
import { rateAccounts } from "../app/actions/site.ts";
import { runChores } from "../lib/chores/run.ts";
import { scores } from "../lib/chores/scores.ts";
import type { Chore } from "../lib/chores/types.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { reports } from "../lib/reports/registry.ts";

let ann: Browser, vic: Browser;
/** Three quarters of those who invited somebody paid a week later, and one in 25 of the others. Two began nine days ago, and one of them invited. */
async function company(accounts = 300) {
  const day = "interval '1 day'";
  await sql(`insert into frondsight.accounts (site_id, id, created_at, first_seen_at, last_seen_at, channel) select 's1', 'c' || i, now() - (40 + i) * ${day}, now() - (40 + i) * ${day}, now() - (30 + i) * ${day}, 'Direct' from generate_series(1, $1::int) i`, [accounts]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, path) select 's1', now() - (40 + i) * ${day} + d * ${day} + interval '1 minute', '$pageview', 'browser', 'c' || i, '/' from generate_series(1, $1::int) i, generate_series(0, 4, 2) d`, [accounts]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id) select 's1', now() - (39 + i) * ${day}, 'invited', 'server', 'c' || i from generate_series(4, $1::int, 4) i`, [accounts]);
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency) select 's1', now() - (32 + i) * ${day}, 'invoice_paid', 'server', 'c' || i, 100, 'EUR' from generate_series(1, $1::int) i where (i % 4 = 0 and i % 16 <> 0) or i % 25 = 1`, [accounts]);
  for (const id of ["keen", "idle"]) {
    await sql(`insert into frondsight.accounts (site_id, id, created_at, first_seen_at, last_seen_at, channel) values ('s1', $1, now() - 9 * ${day}, now() - 9 * ${day}, now() - ${day}, 'Direct')`, [id]);
    await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, path) select 's1', now() - 9 * ${day} + d * 2 * ${day} + interval '1 minute', '$pageview', 'browser', $1, '/' from generate_series(0, 2) d`, [id]);
  }
  await sql(`insert into frondsight.events (site_id, ts, name, source, account_id) values ('s1', now() - 8 * ${day}, 'invited', 'server', 'keen')`);
  await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "$pageview" }, { event: "invited", label: "Invited somebody" }]) });
}
const night = () => runChores("quick", { chores: [scores as Chore], fresh: true }), stepOf = async (id: string) => (await sql<{ score: number | null }>("select score from frondsight.accounts where site_id = 's1' and id = $1", [id]))[0].score;
const list = async (who: Browser, query = {}) => String(await who.show(Accounts, { site: "s1" }, query)).replaceAll("<!-- -->", ""), one = async (id: string) => String(await ann.show(Account, { site: "s1", id })).replaceAll("<!-- -->", "");
beforeEach(async () => { await reset(); delete (globalThis as Record<string, unknown>).__frondsightKept; await makeSite("s1", { currency: "EUR", timezone: "UTC" }); ann = await signedIn(await makeMember("ann@example.com")); vic = await signedIn(await makeMember("vic@example.com", "viewer")); });
afterAll(stop);

describe("who is likely to pay", () => {
  it("is off until an admin switches it on, and offered to admins alone", async () => {
    await company(); expect(await night()).toBe(0); expect(await stepOf("keen")).toBeNull();
    expect(await list(ann, { sort: "revenue" })).toContain("Switch it on in Settings"); expect(await list(vic, { sort: "revenue" })).not.toContain("Switch it on"); expect(await vic.run(() => rateAccounts("s1", true))).toMatchObject({ ok: false });
    expect(await ann.run(() => rateAccounts("s1", true))).toEqual({ ok: true }); expect(await list(ann)).toContain("being worked out for the first time"); expect(await night()).toBe(1);
    expect(await stepOf("keen")).toBeGreaterThan((await stepOf("idle"))!); expect(await stepOf("c4")).toBeNull();
  });
  it("stands in the list, on the page of an account, in the file and in what assistants read", async () => {
    await company(); await ann.run(() => rateAccounts("s1", true)); await night();
    const shown = await list(vic, { sort: "likely" }); expect(shown).toContain("Most likely to pay"); expect(shown).toMatch(/Tried on accounts it had not seen: of \d+ it called [a-z ]+ \d+ paid within 30 days/); expect(shown.indexOf("/accounts/keen")).toBeLessThan(shown.indexOf("/accounts/idle"));
    const keen = await one("keen"); expect(keen).toContain("Invited somebody, as "); expect(keen).toContain("For it"); expect(keen).toContain("It shows what goes together, not why."); expect(await one("idle")).toContain("Not yet: Invited somebody, as "); expect(await one("c4")).not.toContain("It shows what goes together");
    const site = (await siteById("s1"))!, report = (name: string) => reports.find(made => made.name === name)!, listed = await report("list_accounts").run(site, { sort: "likely" }) as any, single = await report("get_account").run(site, { account_id: "keen" }) as any;
    expect(listed.accounts[0]).toMatchObject({ id: "keen", likely: await stepOf("keen") }); expect(listed.accounts[0]).not.toHaveProperty("score"); expect(single.likely).toMatchObject({ score: await stepOf("keen"), couldBring: null }); expect(single.likely.signs[0].text).toContain("as "); expect(single.account).not.toHaveProperty("score_why");
    const file = await (await ann.ask(EXPORT, "/api/app/s1/export?report=accounts", { site: "s1" })).text(); expect(file.split("\n")[0]).toContain("Likely to pay, 1 to 5"); expect(await ann.show(Settings, { site: "s1" })).toContain("Tried on accounts");
  });
  it("is gone from whoever pays at once, and from everybody when it is switched off", async () => {
    await company(); await ann.run(() => rateAccounts("s1", true)); await night(); await insert("events", { site_id: "s1", ts: new Date(), name: "invoice_paid", source: "server", account_id: "keen", revenue: 100, currency: "EUR" });
    expect(await one("keen")).not.toContain("It shows what goes together"); const site = (await siteById("s1"))!; expect((await reports.find(made => made.name === "get_account")!.run(site, { account_id: "keen" }) as any).likely).toBeNull();
    expect(await stepOf("idle")).not.toBeNull(); expect(await ann.run(() => rateAccounts("s1", false))).toEqual({ ok: true }); expect(await sql("select 1 from frondsight.accounts where score is not null or score_why is not null")).toEqual([]); expect(await sql("select 1 from frondsight.chores where id = 'scores'")).toEqual([]);
    expect(await list(ann)).not.toContain("Tried on"); expect((await ann.ask(EXPORT, "/api/app/s1/export?report=accounts", { site: "s1" }).then(answer => answer.text())).split("\n")[0]).not.toContain("Likely");
  });
  it("says how many are missing while there are too few, and gives nobody a step", async () => {
    await company(40); await ann.run(() => rateAccounts("s1", true)); await night(); expect(await list(ann)).toContain("This begins with 30 customers and 60 accounts that did not pay."); expect(await stepOf("keen")).toBeNull(); expect(await list(ann, { sort: "likely" })).not.toContain("Most likely to pay");
  });
  it("learns once a night, and leaves no step behind when it is switched off while it works", async () => {
    await company(); await ann.run(() => rateAccounts("s1", true)); const site = (await siteById("s1", true))!, signal = new AbortController().signal, at = (text: string) => new Date(text), first = await scores.run(site, { state: {}, now: new Date(), signal }) as any;
    expect(first.state.learned.kind).toBe("known"); expect(first.state.after).toBeNull(); const same = await scores.run(site, { state: first.state, now: new Date(), signal }) as any; expect(same.state).toEqual(first.state);
    const old = { ...first.state, day: "2026-12-01" }; expect((await scores.run(site, { state: old, now: at("2026-12-24T01:30:00Z"), signal }) as any).state.day).toBe("2026-12-01"); expect((await scores.run(site, { state: old, now: at("2026-12-24T02:30:00Z"), signal }) as any).state.day).toBe("2026-12-24");
    await sql("update frondsight.sites set score = false"); forgetSite("s1"); expect(await scores.run(site, { state: old, now: at("2026-12-24T02:30:00Z"), signal })).toEqual({ state: {} }); expect(await sql("select 1 from frondsight.accounts where score is not null")).toEqual([]);
  });
});
