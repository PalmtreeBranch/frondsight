import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { cleanProps, looksPersonal, scrubPath } from "../lib/ingest/privacy.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";

/** What strangers, bugs and bad luck send. Nothing here may crash a request, lose the good half of a batch or hold up the server. */
beforeEach(reset);
afterAll(stop);
const NOW = at("2026-12-22T10:00:00Z");
const page = (u: string, extra = {}) => ({ n: "$pageview", u, ...extra });
/** Milliseconds of work for the processor since then. The clock on the wall would also measure what else the computer is doing. */
const since = (before: NodeJS.CpuUsage) => { const { user, system } = process.cpuUsage(before); return (user + system) / 1_000; };

describe("text that was made to hurt", () => {
  it("answers in no time, however long it is", () => {
    const texts = ["a".repeat(200_000), "@".repeat(200_000), "a@".repeat(100_000), "a%40".repeat(50_000), "0 ".repeat(100_000), "+1".repeat(100_000), "a@b.".repeat(50_000), "/a".repeat(100_000),
      // From the security review: these two kept the first version busy for minutes.
      "%40".repeat(3_600), `/${"%2540".repeat(1_000)}`, "%40".repeat(300_000)];
    for (const text of texts) {
      const started = process.cpuUsage();
      looksPersonal(text); scrubPath(text); cleanProps({ a: text, [text]: 1 });
      expect(since(started), text.slice(0, 8)).toBeLessThan(150);
    }
  });
  it("costs hardly more than plain text of the same length", () => {
    const best = (text: string) => {
      const props = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${String.fromCharCode(97 + i)}${text.slice(0, 190)}`, text.slice(0, 199)]));
      return Math.min(...Array.from({ length: 5 }, () => { const started = process.cpuUsage(); for (let i = 0; i < 5; i++) cleanProps(props); return since(started); }));
    };
    // It was 300 times as much, so a request with 100 such events kept the server busy for two seconds.
    const plain = best("ab ".repeat(70));
    for (const text of ["%40", "a%40", "a.b%40"]) expect(best(text.repeat(70)) / plain, text).toBeLessThan(40);
  });
  it("does not hold up the server when it arrives in a page view", async () => {
    const site = await makeSite(), started = process.cpuUsage();
    expect(await recordBrowserHit(site, page(`https://x.se/${"%2540".repeat(700)}`, { p: { note: "%40".repeat(5_000) }, uid: "%40".repeat(5_000), uc: "%40".repeat(5_000) }), from(), NOW)).toBe("ok");
    expect(since(started)).toBeLessThan(500);
  });
  it("stores what is left when a value holds characters that Postgres refuses", async () => {
    const site = await makeSite();
    await recordBrowserHit(site, page("https://x.se/a%00b/%ED%A0%80", { p: { nul: "a\u0000b", half: "\ud83d", cut: `${"x".repeat(199)}😀` }, uc: "sum\u0000mer" }), from(), NOW);
    await recordServerEvents(site, [{ event: "bad\u0000name", accountId: "org\u0000", props: { "k\u0000": "v" } }, { event: "good", accountId: "org1" }], NOW);
    await recordIdentify(site, { accountId: "org1", accountProps: { half: "\udc00" } }, NOW);
    expect((await sql("select name from frondsight.events order by name")).map(row => row.name)).toContain("good");
    expect((await sql("select props from frondsight.events where source = 'browser'"))[0].props.cut).toBe(`${"x".repeat(199)}😀`);
  });
});

describe("one bad event in a batch", () => {
  it("is refused with a reason, and the others are kept", async () => {
    const site = await makeSite(), ok = { event: "ok", accountId: "org1" };
    const result = await recordServerEvents(site, [ok, { ...ok, revenue: 1e15 }, { ...ok, timestamp: -8.64e15 }, { ...ok, timestamp: "0001-01-01" }, { ...ok, id: { a: 1 } }, { ...ok, revenue: true }, { ...ok, currency: 5, revenue: 1 }, ok], NOW);
    expect(result.accepted).toBe(2);
    expect(result.errors.map(error => error.index)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("reads a time in seconds as seconds", async () => {
    const site = await makeSite();
    await recordServerEvents(site, [{ event: "ok", accountId: "org1", timestamp: NOW.getTime() / 1000 }, { event: "ok", accountId: "org1", timestamp: String(NOW.getTime()) }], NOW);
    expect((await sql("select distinct ts from frondsight.events")).map(row => row.ts.toISOString())).toEqual([NOW.toISOString()]);
  });
  it("keeps two long ids apart, and never stores an address that was used as one", async () => {
    const site = await makeSite(), long = "x".repeat(130);
    await recordServerEvents(site, [{ event: "a", accountId: "org1", id: `${long}1` }, { event: "a", accountId: "org1", id: `${long}2` }, { event: "a", accountId: "org1", id: "signup-anna@example.com" }], NOW);
    expect(await sql("select count(*) as n from frondsight.events")).toEqual([{ n: 3 }]);
    expect(JSON.stringify(await sql("select * from frondsight.events"))).not.toContain("anna");
  });
});

describe("what a browser may change", () => {
  it("cannot overwrite what your server or database said about an account", async () => {
    const site = await makeSite(), identify = (p: object) => recordBrowserHit(site, { n: "$identify", u: "https://x.se/", aid: "org1", p }, from(), NOW);
    await identify({ plan: "start", theme: "dark" });
    await recordIdentify(site, { accountId: "org1", accountProps: { plan: "pro" } }, NOW);
    await identify({ plan: "enterprise", theme: "light" });
    expect((await sql("select props from frondsight.accounts"))[0].props).toEqual({ plan: "pro", theme: "light" });
  });
  it("cannot fill an account with thousands of properties", async () => {
    const site = await makeSite();
    for (let i = 0; i < 12; i++) await recordBrowserHit(site, { n: "$identify", u: "https://x.se/", aid: "org1", p: Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`p${i}_${k}`, 1])) }, from(), NOW);
    expect(Object.keys((await sql("select props from frondsight.accounts"))[0].props).length).toBeLessThanOrEqual(100);
  });
});

it("recognises personal keys however they are written, and leaves ordinary ones alone", () => {
  const personal = { guest_name: "Anna", customerName: "Anna", "Contact name": "Anna", first_name: "Anna", phoneNumber: "x", mobile_nr: "x", guest_message: "hi", callTranscript: "hi", "billing-address": "x", authToken: "x", client_ip: "x", dob: 19850101 };
  const ordinary = { plan_name: "Pro", feature_name: "booking", utm_content: "blue", tokens: 1200, messages: 14, has_email: true, message: 3, step_name: "intro", mobile: true, tip: "x", description: "x" };
  const { props, dropped } = cleanProps({ ...personal, ...ordinary });
  expect(dropped.sort()).toEqual(Object.keys(personal).sort());
  expect(props).toEqual(ordinary);
});
