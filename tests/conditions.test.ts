import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, makeSite, reset, sql, stop } from "./helpers.ts";
import { countMatches, describeRule, getRule, matches, parseRule, type AccountRule } from "../lib/alerts/rules.ts";
import { weeklyMessage } from "../lib/alerts/weekly.ts";
import { Params } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { conditionLabel, conditionSql, isWritten, parseCondition, type Condition, type PropFilter } from "../lib/query/conditions.ts";

beforeEach(reset);
afterAll(stop);

const events = (rows: [account: string, name: string, time: string, props?: object][]) => rows.map(([accountId, event, timestamp, props]) => ({ event, accountId, timestamp, props }));

describe("what a step or an alert looks for", () => {
  it("matches the rows it says, whatever the property holds", async () => {
    const site = await makeSite(), time = "2026-12-20T10:00:00Z";
    await recordServerEvents(site, events([["a", "order", time, { plan: "Pro", total: 120 }], ["b", "order", time, { plan: "pro 50% off", total: "12.5" }], ["c", "order", time, { total: "a lot" }], ["d", "order", time, { plan: "free", total: -3 }], ["e", "other", time, { plan: "Pro" }]]), at("2026-12-20T11:00:00Z"));
    const found = async (...filters: PropFilter[]) => {
      const params = new Params(), where = conditionSql(parseCondition({ event: "order", filters }), params);
      return (await sql<{ account_id: string }>(`select account_id from frondsight.events e where ${where} order by 1`, params.values)).map(row => row.account_id).join("");
    };
    expect(await found()).toBe("abcd");
    expect(await found({ key: "plan", op: "is", value: "Pro" })).toBe("a");
    expect(await found({ key: "plan", op: "is_not", value: "Pro" })).toBe("bcd");
    expect(await found({ key: "plan", op: "contains", value: "PRO" })).toBe("ab");
    expect(await found({ key: "plan", op: "contains", value: "50%" })).toBe("b");
    expect(await found({ key: "plan", op: "contains", value: "%" })).toBe("b");
    expect(await found({ key: "plan", op: "contains", value: "_" })).toBe("");
    expect(await found({ key: "plan", op: "exists" })).toBe("abd");
    expect(await found({ key: "plan", op: "not_exists" })).toBe("c");
    expect(await found({ key: "total", op: "gt", value: "12" })).toBe("ab");
    expect(await found({ key: "total", op: "lt", value: "12.5" })).toBe("d");
    expect(await found({ key: "plan", op: "exists" }, { key: "total", op: "gt", value: "50" })).toBe("a");
    expect(await found({ key: "x' or '1'='1", op: "is", value: "'; drop table frondsight.events; --" })).toBe("");
  });
  it("tidies what somebody wrote, and says what is missing", () => {
    expect(parseCondition({ page: " pricing ", event: "ignored" })).toEqual({ page: "/pricing" });
    expect(parseCondition({ event: "order", filters: [{ key: " plan ", op: "exists", value: "left over" }] })).toEqual({ event: "order", filters: [{ key: "plan", op: "exists" }] });
    for (const [input, message] of [
      [null, "Choose an event or a page."], [{}, "Choose an event or a page."], [{ event: "  " }, "Choose an event or a page."],
      [{ event: "order", filters: [{ key: "", op: "is", value: "x" }] }, "Choose a property"], [{ event: "order", filters: [{ key: "plan", op: "or 1=1", value: "x" }] }, "Choose a property"],
      [{ event: "order", filters: [{ key: "plan", op: "is", value: " " }] }, 'Write a value for "plan".'], [{ event: "order", filters: [{ key: "total", op: "gt", value: "many" }] }, '"many" is not a number.'],
    ] as const) expect(() => parseCondition(input), JSON.stringify(input)).toThrow(message);
  });
  it("takes no sign that Postgres refuses or nobody sees, and leaves nothing out in silence", async () => {
    const long = `${"x".repeat(199)}😀`, condition = parseCondition({ event: "or\u0000der\u200b", filters: [{ key: "pl\u0000an", op: "is", value: `Pr\u0000o` }, { key: "note", op: "contains", value: long }] });
    expect(condition).toEqual({ event: "order", filters: [{ key: "plan", op: "is", value: "Pro" }, { key: "note", op: "contains", value: "x".repeat(199) }] });
    const params = new Params(), where = conditionSql(condition, params); expect(await sql(`select 1 from frondsight.events e where ${where} and $${params.add(JSON.stringify(condition)).slice(1)}::jsonb is not null`, params.values)).toEqual([]);
    expect(parseCondition({ page: `pri\u0000cing/${"x".repeat(400)}` }).page).toHaveLength(300); expect(parseCondition({ page: "\u200b", event: "order" })).toEqual({ event: "order" });
    for (const [filters, message] of [[{ plan: "pro" }, "filters must be a list"], ["plan", "filters must be a list"], [Array(6).fill({ key: "plan", op: "exists" }), "5 filters are the most."], [[null], "Choose a property"], [[{ key: { toString: 1 }, op: "is", value: "x" }], "Choose a property"], [[{ key: "plan", op: "is", value: { toString: 1 } }], 'Write a value for "plan".']] as const) expect(() => parseCondition({ event: "order", filters }), JSON.stringify(filters)).toThrow(message);
  });
  it("leaves a half written filter out of the numbers until it says enough", () => {
    const written = (key: string, op: string, value?: string) => isWritten({ key, op, value } as PropFilter);
    expect([written("plan", "is", "pro"), written("plan", "exists"), written("total", "gt", "10")]).toEqual([true, true, true]);
    expect([written("", "is", "pro"), written("plan", "is", ""), written("plan", "is"), written("total", "gt", "1x"), written(" ", "exists")]).toEqual([false, false, false, false, false]);
  });
  it("has a name that can be read", () => {
    const names: [Condition, string][] = [[{ event: "$pageview" }, "Page view"], [{ event: "onb_call_succeeded" }, "Onb call succeeded"], [{ event: "trialStarted" }, "Trial started"], [{ page: "/*" }, "Visited any page"], [{ page: "/docs/*" }, "Viewed a page under /docs"], [{ page: "/pricing" }, "Viewed /pricing"]];
    for (const [condition, name] of names) expect(conditionLabel(condition)).toBe(name);
  });
});

describe("the accounts behind an alert", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const rule = parseRule({ name: "No first call", kind: "stuck", config: { after: { event: "signup" }, until: { event: "call" }, hours: 24 } }) as AccountRule;
  it("come a page at a time, newest first, and none twice", async () => {
    const site = await makeSite();
    await recordServerEvents(site, events(Array.from({ length: 23 }, (_, i) => [`org${String(i).padStart(2, "0")}`, "signup", ago(30 + i)])));
    await recordServerEvents(site, events([["org03", "call", ago(1)], ["fresh", "signup", ago(2)], ["test", "signup", ago(40)]]));
    await sql("update frondsight.accounts set excluded = true where id = 'test'");
    expect(await countMatches("s1", rule)).toBe(22);
    const pages = [await matches("s1", rule, 10, 0), await matches("s1", rule, 10, 10), await matches("s1", rule, 10, 20)].map(page => page.map(match => match.account_id));
    expect(pages.map(page => page.length)).toEqual([10, 10, 2]);
    expect(pages.flat()).toEqual(Array.from({ length: 23 }, (_, i) => `org${String(i).padStart(2, "0")}`).filter(id => id !== "org03"));
  });
  it("are only shown for a rule of the same site", async () => {
    await makeSite(); await makeSite("s2");
    const [saved] = await sql<{ id: string }>("insert into frondsight.alert_rules (site_id, name, kind, config) values ('s1', $1, $2, $3) returning id", [rule.name, rule.kind, JSON.stringify(rule.config)]);
    expect((await getRule("s1", saved.id))?.name).toBe("No first call");
    for (const [site, id] of [["s2", saved.id], ["s1", "1; drop table x"], ["s1", undefined]] as const) expect(await getRule(site, id)).toBeUndefined();
  });
  it("are described the way a person would, and refuse a wait that makes no sense", () => {
    expect(describeRule(rule, "clinic")).toBe('No "Call" within 24 hours of "Signup"');
    expect(describeRule(parseRule({ name: "x", kind: "stuck", config: { after: "created", until: { event: "call" }, hours: 72 } }), "clinic")).toBe('No "Call" within 3 days of the clinic being created');
    expect(describeRule(parseRule({ name: "x", kind: "quiet", config: { event: "any", days: 1 } }))).toBe("No activity for 1 day");
    for (const hours of [0, 2161, "soon", undefined]) expect(() => parseRule({ name: "x", kind: "stuck", config: { after: "created", until: { event: "call" }, hours } })).toThrow("between 1 hour and 90 days");
    // Nobody has to find a name before they can save.
    expect(parseRule({ name: " ", kind: "quiet", config: { event: { event: "call" }, days: 3 } }).name).toBe('No "Call" any more'); expect(() => parseRule({ kind: "nothing" })).toThrow("Choose what the alert is about.");
  });
});

it("tells in the weekly message where a funnel loses people and who an alert is about, with links", async () => {
  vi.stubEnv("PUBLIC_URL", "https://analytics.example.com");
  await makeSite(); const site = (await siteById("s1", true))!, now = at("2026-12-21T08:00:00Z");
  await recordServerEvents(site, events([["a", "signup", "2026-12-15T10:00:00Z"], ["b", "signup", "2026-12-16T10:00:00Z"], ["c", "signup", "2026-12-17T10:00:00Z"], ["a", "call", "2026-12-18T10:00:00Z"]]), now);
  const [funnel] = await sql<{ id: string }>(`insert into frondsight.funnels (site_id, name, steps) values ('s1', 'Start', '[{"event":"signup"},{"event":"call"}]') returning id`);
  const [rule] = await sql<{ id: string }>(`insert into frondsight.alert_rules (site_id, name, kind, config) values ('s1', 'No call', 'stuck', '{"after":{"event":"signup"},"until":{"event":"call"},"hours":24}') returning id`);
  const { lines, link } = await weeklyMessage(site, now);
  expect(lines.at(-2)).toEqual({ head: ["Funnels"], text: 'Start: 1 of 3 finished. 2 have not reached "Call"', url: `https://analytics.example.com/s1/funnels/${funnel.id}?range=custom&from=2026-12-14&to=2026-12-20` });
  expect(lines.at(-1)).toEqual({ head: ["Alerts"], text: "No call: 2 accounts right now", url: `https://analytics.example.com/s1/alerts/${rule.id}` });
  expect(link).toEqual({ label: "Open the overview", url: "https://analytics.example.com/s1?range=custom&from=2026-12-14&to=2026-12-20" });
  vi.unstubAllEnvs();
});
