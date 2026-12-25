import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, stop } from "./helpers.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { makeKey, type Hand, type Wanted } from "../lib/auth/making.ts";
import { siteById } from "../lib/core/sites.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { everyChange } from "../lib/reports/all.ts";
import { LISTS } from "../lib/reports/lists.ts";
import { reports } from "../lib/reports/registry.ts";
import { meant } from "../lib/reports/wrong.ts";

const named = (name: string) => ({ params: Promise.resolve({ name }) }) as never;
const call = (key: string, query: string, body?: string) => new Request(`https://stats.example.com/api/v1/x${query}`, { headers: { authorization: `Bearer ${key}` }, ...(body === undefined ? {} : { method: "POST", body }) }) as never;
let ws: string, ann: Hand, key: string;
const make = async (wanted: Partial<Wanted> = {}) => (await makeKey(ann, ws, { name: "Test", rights: ["read", "visits", "money", "manage", "notes", "share"], sites: ["s1"], ...wanted })).key;
const read = async (answer: Response) => ({ status: answer.status, headers: answer.headers, body: await answer.json() as any });
const ask = async (name: string, query = "", by = key) => read(await report(call(by, query && `?${query}`), named(name)));
const send = async (name: string, body: string) => read(await change(call(key, "", body), named(name)));
const calm = () => { for (const one of Object.values(limits)) (one as any).buckets?.clear(); };
beforeEach(async () => { calm(); await reset(); const first = await makeMember("ann@example.com"); ws = first.workspace!; ann = { person: first.id, role: "admin", sites: null }; await makeSite("s1", { workspace_id: ws }); key = await make(); });
afterAll(stop);

describe("a question that cannot be answered", () => {
  it("is refused by every report, with a word and the setting it is about, and never with an answer or a fault", async () => {
    for (const { name, input } of reports) {
      calm();
      const [some] = Object.keys(input.properties).filter(key => key !== "filters"), long = "x".repeat(10_000);
      const wrong: [string, string][] = [["nosuchthing=1", "unknown_argument"], ["constructor=1", "unknown_argument"], [`${long}=1`, "unknown_argument"], ...(input.required || "funnel_id" in input.properties ? [] : [["filter.contry=SE", "unknown_argument"]] as [string, string][]),
        ...(some ? [[`${some}=1&${some}=2`, "twice"], [`${some}=`, "wrong_value"], [`${some}=${long}`, "wrong_value"], [`${some.slice(0, -1)}_=1`, "unknown_argument"]] as [string, string][] : [])];
      for (const [query, code] of wrong) {
        const { status, body } = await ask(name, query);
        expect([status, body.code], `${name}?${query.slice(0, 60)} ${JSON.stringify(body).slice(0, 200)}`).toEqual([400, code]); expect(body.error).toMatch(/^.{5,600}$/s);
      }
    }
  });
  it("says what was meant", async () => {
    expect((await ask("get_breakdown", "by=page&limitt=5")).body).toMatchObject({ error: 'There is no setting called "limitt". Did you mean "limit"?', code: "unknown_argument", field: "limitt" });
    expect((await ask("get_overveiw")).body).toMatchObject({ code: "unknown_name", error: expect.stringContaining('"get_overview"') });
    expect((await ask("get_breakdown", "by=pages")).body).toMatchObject({ code: "wrong_value", field: "by", known: expect.arrayContaining(["page"]) });
    expect((await ask("get_breakdown", "")).body).toMatchObject({ code: "missing", field: "by", error: expect.stringContaining("page") });
    for (const limit of ["0", "-1", "1001", "2.5", "many", "1e2x"]) expect((await ask("get_breakdown", `by=page&limit=${limit}`)).body, limit).toMatchObject({ code: "wrong_value", field: "limit" });
    expect(meant("Timezone", ["timezone"])).toBe("timezone"); expect(meant("zzz", ["timezone", "by"])).toBeUndefined();
  });
  it("is refused by every change, and a body that is no object with it", async () => {
    key = await make({ rights: ["read", "manage", "notes", "share", "remove", "delete", "keys", "people"], sites: null });
    for (const { name } of everyChange()) {
      calm(); expect((await send(name, JSON.stringify({ nosuchthing: 1 }))).body, name).toMatchObject({ code: "unknown_argument" });
      for (const body of ["{", "[]", "7", '"x"', "null", ""]) { const { status, body: said } = await send(name, body); expect([status, said.code], `${name} ${body}`).toEqual([400, "not_json"]); }
      expect((await send(name, JSON.stringify({ text: "x".repeat(70_000) }))).status, name).toBe(413);
    }
  });
});

describe("how often a program may ask", () => {
  // A limit fills up again with the time, two a second for a workspace. A busy machine takes longer than that for 120 questions.
  beforeEach(() => { vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] }); }); afterEach(() => { vi.useRealTimers(); });
  it("stands on every answer, also on one that is refused", async () => {
    const first = await ask("list_events"); expect([first.headers.get("ratelimit-limit"), first.headers.get("ratelimit-remaining")]).toEqual(["120", "119"]); expect(first.headers.get("access-control-expose-headers")).toContain("ratelimit-remaining");
    expect((await ask("list_events", "x=1")).headers.get("ratelimit-remaining")).toBe("118"); expect((await ask("list_events")).headers.get("retry-after")).toBeNull();
    for (let i = 0; i < 125; i++) limits.programsOwn.allow((await import("../lib/auth/keys.ts").then(({ openKey }) => openKey(new Headers({ authorization: `Bearer ${key}` }))))!.id);
    const last = await ask("list_events"); expect([last.status, last.body.code, last.headers.get("ratelimit-remaining")]).toEqual([429, "too_many", "0"]); expect(Number(last.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another key of an own install has its own.
    expect((await ask("list_events", "", await make())).status).toBe(200);
  });
  it("is shared by all keys of a workspace on a service, with the time of the database", async () => {
    const off = hostedOn();
    try {
      const other = await make(); expect((await ask("list_events")).headers.get("ratelimit-limit")).toBe("60");
      for (let i = 0; i < 59; i++) await ask("nosuch"); expect((await ask("list_events")).status).toBe(429); expect((await ask("list_events", "", other)).status).toBe(200);
      for (let i = 0; i < 59; i++) await ask("nosuch", "", other); const third = await ask("list_events", "", await make()); expect([third.status, third.headers.get("ratelimit-limit")]).toEqual([429, "120"]);
      // Whichever ends first is told, and that is the one with fewer left, not the one of which more is used.
      calm(); for (let i = 0; i < 30; i++) await ask("nosuch"); const fresh = await ask("list_events", "", other); expect(["limit", "remaining"].map(word => fresh.headers.get(`ratelimit-${word}`))).toEqual(["60", "59"]);
      calm(); limits.work.charge(ws, 25); const slow = await ask("list_events"); expect([slow.status, slow.body.code]).toEqual([429, "too_much_work"]); expect(Number(slow.headers.get("retry-after"))).toBeGreaterThanOrEqual(15);
      calm(); await ask("get_overview"); expect(limits.work.look(ws, 0).left).toBeLessThan(20);
    } finally { off(); }
  });
});

describe("rows and fields", () => {
  beforeEach(async () => {
    expect(await recordServerEvents((await siteById("s1"))!, Array.from({ length: 30 }, (_, i) => ({ event: `event_${i}`, accountId: `a${i}` })) as never)).toMatchObject({ accepted: 30 });
    for (let i = 0; i < 30; i++) await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `v${i}`, started_at: new Date(Date.now() - 3_600_000), last_at: new Date(Date.now() - 3_600_000), pageviews: 1, utm_campaign: `c${i}` });
  });
  it("says when a list was cut, and only then", async () => {
    const short = (await ask("get_breakdown", "by=utm_campaign&limit=5")).body; expect([short.rows.length, short.more]).toEqual([5, true]);
    const whole = (await ask("get_breakdown", "by=utm_campaign&limit=30")).body; expect([whole.rows.length, whole.more]).toEqual([30, undefined]);
    expect((await ask("get_breakdown", "by=utm_campaign&limit=1000")).status).toBe(200);
    const pages = [1, 2].map(page => ask("list_accounts", `limit=20&page=${page}&fields=id`)), ids = (await Promise.all(pages)).flatMap(({ body }) => body.accounts.map((row: any) => row.id)); expect(new Set(ids).size).toBe(30);
  });
  it("keeps the fields that were asked for, and knows no others", async () => {
    const { body } = await ask("get_breakdown", "by=utm_campaign&limit=5&fields=value,visitors"); expect(body.period.timezone).toBeTruthy(); for (const row of body.rows) expect(Object.keys(row).sort()).toEqual(["value", "visitors"]);
    expect((await ask("list_events", "fields=name")).body[0]).toEqual({ name: expect.any(String) });
    expect((await ask("get_breakdown", "by=utm_campaign&fields=value,visitor")).body).toMatchObject({ code: "wrong_value", field: "fields", error: expect.stringContaining('Did you mean "visitors"?') });
    for (const [name, { rows, cut }] of Object.entries(LISTS)) { const { answer } = ANSWERS[name]; if (rows) expect(answer[rows].of, name).toBeTruthy(); if (cut) expect(answer[cut], name).toBeTruthy(); }
  });
});

describe("the time zone of a question", () => {
  it("moves the days, and says which it was", async () => {
    const day = async (zone: string) => (await ask("get_overview", `from=2026-12-01&to=2026-12-01&timezone=${zone}`)).body.period;
    expect(await day("America/New_York")).toMatchObject({ from: "2026-12-01T05:00:00.000Z", timezone: "America/New_York" }); expect(await day("Asia/Tokyo")).toMatchObject({ from: "2026-11-30T15:00:00.000Z" });
    expect((await ask("get_overview", "timezone=Mars/Base")).body).toMatchObject({ code: "wrong_value", field: "timezone" });
  });
});
