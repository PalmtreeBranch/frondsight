import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/v1/changes/[name]/route.ts";
import { FIELDS } from "../lib/alerts/fill.ts";
import { KINDS, ONLY, OPS, type Kind } from "../lib/alerts/kinds.ts";
import type { Happening } from "../lib/alerts/match.ts";
import { DAILY, HOURLY, MAILS } from "../lib/alerts/put.ts";
import { listRules } from "../lib/alerts/rules.ts";
import { saveRule } from "../lib/alerts/save.ts";
import { summaryOf } from "../lib/alerts/summary.ts";
import { sayJump, saySilence } from "../lib/alerts/traffic.ts";
import { sayAccounts, sayHappened } from "../lib/alerts/words.ts";
import { createKey } from "../lib/auth/keys.ts";
import type { Site } from "../lib/core/sites.ts";
import { ownBody } from "../lib/hooks/shapes.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { alertChanges } from "../lib/reports/alerts.ts";
import { changes } from "../lib/reports/changes.ts";
import { reports } from "../lib/reports/registry.ts";
import { makeSite, reset, stop } from "./helpers.ts";

/* What somebody copies out of the two guides about alerts and messages has to work, and what they list is what there is. */

const guide = (name: string) => readFileSync(new URL(`../docs/${name}.md`, import.meta.url), "utf8"), alerts = guide("alerts"), messages = guide("messages");
const blocks = (text: string, language: string) => [...text.matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\``, "gm"))].map(match => match[1]);
/** The rows of the table whose heading begins with this, without the heading. */
const table = (text: string, head: string) => { const lines = text.split("\n"), at = lines.findIndex(line => line.startsWith(`| ${head} |`)); expect(at, head).toBeGreaterThan(-1); const rest = lines.slice(at + 2); return rest.slice(0, rest.findIndex(line => !line.startsWith("|"))).map(line => line.slice(1, -1).split(" | ").map(cell => cell.trim())); };
const quoted = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map(match => match[1]);

let site: Site;
beforeEach(async () => { await reset(); vi.stubEnv("PUBLIC_URL", "https://analytics.example.com"); site = await makeSite("shop", { name: "Shop", currency: "EUR", timezone: "Europe/Stockholm" }); });
afterEach(() => vi.unstubAllEnvs());
afterAll(stop);
const send = async (name: string, body: unknown) => { const answer = await POST(new Request(`http://localhost/api/v1/changes/${name}`, { method: "POST", headers: { authorization: `Bearer ${await createKey("shop", "Server", "write")}` }, body: JSON.stringify(body) }), { params: Promise.resolve({ name }) }); return { status: answer.status, body: await answer.json() as any }; };

describe("the guide to alerts", () => {
  it("names every kind that the form offers", () => expect(table(alerts, "When").map(([kind]) => kind)).toEqual(Object.values(KINDS).map(({ label }) => label)));
  it("lists every field, and no other", () => expect(table(alerts, "Field").flatMap(([names]) => quoted(names)).sort()).toEqual([...Object.keys(FIELDS).map(name => `{{${name}}}`), "{{property:name}}"].sort()));
  it("says how much is sent in an hour and in a day", () => expect(/After (\d+) messages.* up to (\d+) messages a day, and those of a workspace up to (\d+) mails/.exec(alerts)!.slice(1).map(Number)).toEqual([HOURLY, DAILY, MAILS]));
  it("says how much goes to web addresses in a day", () => { const most = Number(/up to ([\d,]+) messages a day to such addresses/.exec(messages)![1].replace(",", "")); expect([limits.hooks.allow("guide", most + 1), limits.hooks.allow("guide", most), limits.hooks.allow("guide")]).toEqual([false, true, false]); });
  it("shows a request that works, and what comes back", async () => {
    const [call] = blocks(alerts, "bash"), [answer] = blocks(alerts, "json"), said = JSON.parse(answer.replace(/0b0f…/g, "ID")); expect(call).toContain("/api/v1/changes/save_alert");
    const { status, body } = await send("save_alert", JSON.parse(/-d '([\s\S]*?)'/.exec(call)![1])); expect(status).toBe(200); expect({ ...body, id: "ID", open: body.open.replace(body.id, "ID") }).toEqual(said);
    // Once more, and nothing is added.
    expect((await send("save_alert", JSON.parse(/-d '([\s\S]*?)'/.exec(call)![1]))).body.added).toBe(false); expect(await listRules("shop")).toHaveLength(1);
  });
  it("explains every address and what each of them takes", () => {
    for (const [address, takes] of table(alerts, "Address")) { const name = quoted(address)[0].split("/").at(-1)!, change = changes.find(one => one.name === name); expect(change, name).toBeDefined(); const known = Object.keys(change!.input.properties); expect(quoted(takes).filter(field => !["true", "false"].includes(field)).sort(), name).toEqual(known.sort()); }
    expect(table(alerts, "Address").map(([address]) => quoted(address)[0].split("/").at(-1)).sort()).toEqual([...alertChanges.map(({ name }) => name), "save_delivery"].sort());
  });
  it("shows conditions that can be sent, for every kind", async () => {
    const kinds: string[] = [];
    for (const [names, shown] of table(alerts, "`kind`")) for (const kind of quoted(names)) {
      kinds.push(kind); const given = quoted(shown).filter(text => text.startsWith("{")); if (["likely", "shield", "broken"].includes(kind)) { expect(shown).toBe("none"); continue; } expect(given.length, kind).toBeGreaterThan(0);
      for (const conditions of given) { const { status, body } = await send("save_alert", { name: conditions, kind, conditions: JSON.parse(conditions), dry: true }); expect({ status, error: body.error }, conditions).toEqual({ status: 200, error: undefined }); }
      // The other words that a condition can be, and what else can stand in it.
      const [first] = given.map(text => JSON.parse(text)), rest = quoted(shown).filter(text => /^"/.test(text)), name = Object.keys(first)[0];
      for (const text of rest) { const more = /^"\w+": /.test(text) ? JSON.parse(`{${text}}`) : { [name]: JSON.parse(text) }; expect((await send("save_alert", { name: text, kind, conditions: { ...first, ...more }, dry: true })).status, `${kind} ${text}`).toBe(200); }
    }
    expect(kinds.sort()).toEqual(Object.keys(KINDS).sort());
    const only = /`only`, a list of up to five such as `([^`]+)`\. (.*)$/m.exec(alerts)!, [fields, ops] = only[2].split(" `op` is "); expect((await send("save_alert", { name: "Only", kind: "event", conditions: { event: { event: "signup" }, only: [JSON.parse(only[1])] }, dry: true })).status).toBe(200);
    expect(quoted(fields).filter(name => !["field", "property:"].includes(name))).toEqual(Object.keys(ONLY)); expect(quoted(ops)).toEqual(Object.keys(OPS));
  });
  it("asks for what was sent with words that the report knows", async () => {
    const [, call] = blocks(alerts, "bash"), address = new URL(/https:\S+/.exec(call)![0]), args = Object.fromEntries([...call.matchAll(/-d (\w+)=(\S+)/g)].map(([, name, value]) => [name, value])), report = reports.find(one => address.pathname === `/api/v1/reports/${one.name}`)!;
    expect(args).toEqual({ result: "failed", from: "2026-12-01" }); expect(Object.keys(args).filter(name => !Object.hasOwn(report.input.properties, name))).toEqual([]); expect(await report.run(site, args)).toEqual({ messages: [], next: null });
  });
});

describe("the guide to messages", () => {
  const now = new Date("2026-12-23T14:05:12Z"), rule = { id: "0b0f", name: "Every payment" }, rows = () => new Map(table(messages, "`type`").flatMap(([types, , data]) => quoted(types).map(type => [type, data] as const)));
  /** Everything is known about it. */
  const paid: Happening = { id: 1, ts: new Date("2026-12-23T14:04:58Z"), at: now, name: "invoice_paid", title: null, account_id: "acct_1024", user_id: "user_7", visitor_id: "v", session_id: "s", path: "/pricing", props: { plan: "growth" }, payer: { provider: "Stripe", what: "customer", id: "cus_QWERTY12345678", page: "https://dashboard.stripe.com/customers/cus_QWERTY12345678" }, account_props: null, revenue: 49, currency: "EUR", country: "SE", region: null, city: null, device: "Desktop", browser: "Chrome", os: "Windows",
    channel: "Paid search", referrer_host: "google.com", utm_source: "google", utm_medium: "cpc", utm_campaign: "spring-sale", utm_content: "blue", utm_term: "analytics", first_visit: new Date("2026-12-02T09:12:40Z"), plan: "growth", monthly: 49, monthly_currency: "EUR", trial_ends_at: new Date("2026-12-26T09:00:00Z"), ends_at: new Date("2027-01-26T09:00:00Z"), first: true };
  const facts = (kind: Kind, config: object) => sayHappened(site, { ...rule, kind, config }, paid, now).facts!;
  /** What a program can find in it, by its names. */
  const told = (data: string) => quoted(data).filter(name => !["jump", "silence", "now", "before"].includes(name));

  it("shows a payment as a program gets it", () => {
    const shown = JSON.parse(blocks(messages, "json")[0]), real = JSON.parse(ownBody({ type: "alert.payment", at: now, site, about: facts("payment", { which: "all", from: null, only: [] }) }, { subject: "New customer: EUR 49 from acct_1024", intro: "", lines: [], link: { label: "Open it", url: "https://analytics.example.com/shop/accounts/acct_1024" } }));
    expect([shown.type, shown.timestamp]).toEqual([real.type, real.timestamp]); expect(Object.keys(shown.data.message).filter(name => !(name in real.data.message))).toEqual([]);
    for (const [name, value] of Object.entries(shown.data)) if (!["rule", "message", "site"].includes(name)) expect(real.data[name], name).toEqual(value); expect(real.data).toMatchObject({ rule, site: shown.data.site });
    const { words, ...said } = sayHappened(site, { ...rule, kind: "payment", config: { which: "all", from: null, only: [] } }, paid, now); expect(shown.data.message.subject).toBe(words!.subject.replace(/\{\{(\w+)\}\}/g, (_, name) => String((said as Record<string, unknown>)[name])));
  });
  it("lists what stands in each type", async () => {
    const list = rows(), event = told(list.get("alert.event")!); expect(event.sort()).toEqual(Object.keys(facts("event", { event: { event: "x" }, once: false, only: [] })).sort());
    for (const type of ["alert.payment", "alert.trial"]) expect(list.get(type)).toMatch(/^The same/);
    expect(Object.keys(facts("payment", { which: "all", from: null, only: [] })).sort()).toEqual(event); expect(Object.keys(facts("trial", { what: "ends", only: [] })).filter(name => !event.includes(name))).toEqual(told(list.get("alert.trial")!).filter(name => name !== "amount"));
    const jump = sayJump(site, rule, { hour: 90, usual: 10 }, { source: ["google.com", 80], page: ["/pricing", 70] }).facts!, silence = saySilence(site, rule, { usually: 12 }, now, now).facts!; expect([...new Set([...Object.keys(jump), ...Object.keys(silence)])].sort()).toEqual(told(list.get("alert.traffic")!).sort());
    const accounts = sayAccounts(site, { ...rule, kind: "stuck" }, "Did nothing", [{ account_id: "a", since: now, props: null }], now).facts as { alerts: Record<string, any>[] }; expect([...new Set(told(list.get("alert.accounts")!))].sort()).toEqual(["alerts", ...new Set([...Object.keys(accounts.alerts[0]), ...Object.keys(accounts.alerts[0].accounts[0])])].sort());
    expect(Object.keys((await summaryOf(site, "week", now)).facts).filter(name => !told(list.get("summary.week")!).includes(name))).toEqual([]);
  });
  it("names every type", () => {
    const code = ["alerts/due", "alerts/tell", "alerts/raise", "alerts/put", "alerts/words", "alerts/traffic", "alerts/weekly", "alerts/forget", "hooks/hooks"].map(name => readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), "utf8")).join("\n");
    const known = new Set([...code.matchAll(/type: "([a-z]+(?:\.[a-z]+)?)"/g)].map(match => match[1])), list = [...rows().keys()]; expect([...known].filter(type => !list.includes(type))).toEqual([]);
    // Those that are put together from a kind.
    expect(list.filter(type => !known.has(type)).sort()).toEqual(["alert.broken", "alert.counted", "alert.event", "alert.held", "alert.payment", "alert.trial", "summary.month", "summary.week"].filter(type => !known.has(type)).sort());
  });
});

it("an alert that a program saved is one that somebody finds in the app", async () => {
  await send("save_alert", { name: "Large payments", kind: "payment", conditions: { from: 500 } }); const [rule] = await listRules("shop"); expect(rule).toMatchObject({ name: "Large payments", kind: "payment", config: { which: "all", from: 500, only: [] }, enabled: true, to_whom: {} });
  await saveRule(site, { name: "Large payments", kind: "payment", config: { which: "all", from: "600" } }, { id: rule.id }); expect((await listRules("shop"))[0].config).toMatchObject({ from: 600 });
});
