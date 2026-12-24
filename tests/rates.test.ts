import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { rates as chore } from "../lib/chores/rates.ts";
import { tx } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { bankDayBefore, EVERY_DAY, fetchRates, FIRST, forgetRates, isBankDay, keepRates, LAST_DAYS, newestBankDay, plusDays, rateNow, ratesFor, ratesHere, readRates } from "../lib/money/rates.ts";
import { hostedOn, makeSite, reset, sql, stop } from "./helpers.ts";

type Day = [day: string, rates: Record<string, string | number>];
/** A file in the form of the bank, the newest day first. */
const file = (days: Day[]) => `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><gesmes:subject>Reference rates</gesmes:subject><gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender><Cube>${
  [...days].sort(([a], [b]) => (a < b ? 1 : -1)).map(([day, rates]) => `<Cube time="${day}">${Object.entries(rates).map(([currency, rate]) => `<Cube currency="${currency}" rate="${rate}"/>`).join("")}</Cube>`).join("")}</Cube></gesmes:Envelope>`;
/** Every working day of the bank from one to another. A dollar gets a little dearer each day, so that every day can be told from the others. */
const daysOf = (from: string, to: string): Day[] => { const days: Day[] = []; for (let day = from; day <= to; day = plusDays(day, 1)) if (isBankDay(day)) days.push([day, { USD: (1 + (Date.parse(day) / 86_400_000) / 1e6).toFixed(6), JPY: "172.84" }]); return days; };

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
const servers: Server[] = [];
/** A bank on this machine. `days` is everything that it has told so far. */
async function bank(days: Day[], serve?: RequestListener) {
  const seen = { asked: [] as string[], days };
  const server = createServer((request, response) => {
    seen.asked.push(request.url!.split("/").at(-1)!);
    if (serve) return serve(request, response);
    const last = seen.days.at(-1)![0], packed = String(request.headers["accept-encoding"]).includes("gzip"), text = file(request.url!.includes("90d") ? seen.days.filter(([day]) => day >= plusDays(last, -89)) : seen.days);
    response.writeHead(200, { "content-type": "text/xml", ...(packed ? { "content-encoding": "gzip" } : {}) }).end(packed ? gzipSync(text) : text);
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  holder.__frondsightOutside = { instead: url => (url.host === "www.ecb.europa.eu" ? `http://127.0.0.1:${(server.address() as AddressInfo).port}` : undefined) };
  return seen;
}
const SHORT = "eurofxref-hist-90d.xml", LONG = "eurofxref-hist.xml", at = (text: string) => new Date(text);
const one = async (day: string, currency: string) => (await ratesFor([day], [currency]))(day, currency);

beforeEach(async () => { await reset(); await sql("truncate frondsight.rates"); forgetRates(); });
afterEach(async () => { delete holder.__frondsightOutside; await Promise.all(servers.splice(0).map(server => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }))); });
afterAll(stop);

describe("the days of the bank", () => {
  it("are all but weekends and six holidays", () => {
    const closed = ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-12-25", "2024-03-29", "2024-04-01", "2025-04-18", "2025-04-21", "2027-03-26", "2027-03-29", "2008-03-21", "2008-03-24", "2038-04-23", "2038-04-26"];
    for (const day of closed) { expect(new Date(day).getUTCDay() % 6, day).toBeGreaterThan(0); expect(isBankDay(day), day).toBe(false); }
    for (const day of ["2026-12-22", "2026-12-24", "2026-12-31", "2026-04-02", "2026-04-07", "2026-05-14"]) expect(isBankDay(day), day).toBe(true);
    for (const day of ["2026-12-26", "2026-12-27", "2026-12-19"]) expect(isBankDay(day), day).toBe(false);
    let open = 0; for (let day = "2026-01-01"; day < "2027-01-01"; day = plusDays(day, 1)) if (isBankDay(day)) open++;
    expect(open).toBe(256);
  });
  it("come out in the afternoon", () => {
    expect(bankDayBefore("2026-12-28")).toBe("2026-12-24");
    expect(bankDayBefore("2026-04-07")).toBe("2026-04-02");
    expect(newestBankDay(at("2026-12-22T15:09:59Z"))).toBe("2026-12-21");
    expect(newestBankDay(at("2026-12-22T15:10:00Z"))).toBe("2026-12-22");
    expect(newestBankDay(at("2026-12-27T20:00:00Z"))).toBe("2026-12-24");
  });
});

describe("a file of the bank", () => {
  const now = at("2026-12-23T09:00:00Z");
  it("is read with the oldest day first, and every rate stays as it was written", () => {
    expect(readRates(file([["2026-12-21", { USD: "1.0700", JPY: "172.5" }], ["2026-12-22", { USD: "1.069", HUF: "366.55" }]]), now)).toEqual([
      { day: "2026-12-21", currency: "USD", rate: "1.0700" }, { day: "2026-12-21", currency: "JPY", rate: "172.5" }, { day: "2026-12-22", currency: "USD", rate: "1.069" }, { day: "2026-12-22", currency: "HUF", rate: "366.55" }]);
  });
  it("may be written in another way and mean the same", () => {
    const other = `<e:Envelope xmlns:e="x"><e:Cube>\n  <e:Cube\n    time = '2026-12-22' >\n <e:Cube rate='1.069' currency='USD'></e:Cube><e:Cube rate="172.84" currency="JPY" note="a &gt; b" />\n</e:Cube></e:Cube></e:Envelope>\n`;
    expect(readRates(other, now)).toEqual([{ day: "2026-12-22", currency: "USD", rate: "1.069" }, { day: "2026-12-22", currency: "JPY", rate: "172.84" }]);
  });
  it("loses what is no day, no currency and no rate, and nothing else", () => {
    const rates = readRates(file([["2026-02-30", { USD: 1 }], ["1998-12-31", { USD: 1 }], ["2027-01-05", { USD: 1 }], ["yesterday", { USD: 1 }],
      ["2026-12-22", { USD: "1.069", EUR: "1", usd: "2", USDT: "3", JPY: "0", HUF: "-5", SEK: "N/A", DKK: "", CHF: "1e3", NOK: "1234567890", GBP: "0.83609" }]]).replace('currency="GBP"', 'currency="GBP" ') + " ", now);
    expect(rates).toEqual([{ day: "2026-12-22", currency: "USD", rate: "1.069" }, { day: "2026-12-22", currency: "GBP", rate: "0.83609" }]);
  });
  it("loses a slip of the pen, which would count a payment a hundred times over", () => {
    const usd = (days: Day[]) => readRates(file(days), now).map(({ day, rate }) => `${day.slice(8)} ${rate}`);
    expect(usd([["2026-12-17", { USD: "1.07" }], ["2026-12-18", { USD: "107" }], ["2026-12-21", { USD: "1.071" }], ["2026-12-22", { USD: "0.0107" }]])).toEqual(["17 1.07", "21 1.071"]);
    // The largest change that there ever was, and a currency that comes back after years.
    expect(usd([["2001-02-21", { TRL: "624367" }], ["2001-02-22", { TRL: "1050000" }]])).toHaveLength(2);
    expect(usd([["2008-12-09", { ISK: "290" }], ["2018-02-01", { ISK: "90" }]])).toHaveLength(2);
  });
  it("is refused when it broke off, holds nothing or is something else", () => {
    const whole = file(daysOf("2026-12-01", "2026-12-22"));
    expect(() => readRates(whole.slice(0, whole.length / 2), now)).toThrow("The file of the European Central Bank broke off");
    for (const text of ["", "<!doctype html><html><body>Maintenance</body></html>", "{}"]) expect(() => readRates(text, now), text).toThrow("something else than its rates");
    expect(() => readRates(file([]), now)).toThrow("no rates in it");
  });
});

describe("asking the bank", () => {
  it("brings the last days first and then all the years, once", async () => {
    const seen = await bank([[FIRST, { USD: "1.1789" }], ["1999-01-05", { USD: "1.1790" }], ...daysOf("2026-09-01", "2026-12-22")]), now = at("2026-12-23T09:00:00Z");
    expect(await ratesHere()).toBeNull();
    const first = await fetchRates({ now });
    expect(seen.asked).toEqual([SHORT, LONG]);
    expect(first).toEqual({ asked: 2, added: 2 * (seen.days.length - 2) + 2 + 1 });
    expect(await ratesHere()).toEqual({ first: FIRST, last: "2026-12-22" });
    expect(await fetchRates({ now })).toEqual({ asked: 0, added: 0 });
    // Wednesday, once the bank has told its rates. Until it has, it is asked again.
    expect(await fetchRates({ now: at("2026-12-23T15:05:00Z") })).toEqual({ asked: 0, added: 0 });
    expect(await fetchRates({ now: at("2026-12-23T15:15:00Z") })).toEqual({ asked: 1, added: 0 });
    seen.days.push(...daysOf("2026-12-23", "2026-12-23"));
    expect(await fetchRates({ now: at("2026-12-23T15:45:00Z") })).toEqual({ asked: 1, added: 2 });
    for (const time of ["2026-12-23T16:15:00Z", "2026-12-24T09:00:00Z"]) expect((await fetchRates({ now: at(time) })).asked, time).toBe(0);
    expect(seen.asked).toEqual([SHORT, LONG, SHORT, SHORT]);
  });
  it("asks nothing over Christmas", async () => {
    const seen = await bank([[FIRST, { USD: "1.1789" }], ...daysOf("2026-09-01", "2026-12-24")]);
    await fetchRates({ now: at("2026-12-24T16:00:00Z") });
    for (const time of ["2026-12-25T16:00:00Z", "2026-12-26T16:00:00Z", "2026-12-27T23:59:00Z", "2026-12-28T15:00:00Z"]) await fetchRates({ now: at(time) });
    expect(seen.asked).toEqual([SHORT, LONG]);
  });
  it("does not ask for all the years a second time when they begin later one day", async () => {
    const seen = await bank(daysOf("2026-06-01", "2026-12-22")), now = at("2026-12-23T09:00:00Z");
    await fetchRates({ now }); await fetchRates({ now });
    expect(seen.asked).toEqual([SHORT, LONG]);
    expect(await one("2020-01-15", "USD")).toBe("none");
  });
  it("keeps the last days when the long file does not come, and goes on with that one", async () => {
    let broken = true;
    const days: Day[] = [[FIRST, { USD: "1.1789" }], ...daysOf("2026-09-01", "2026-12-22")], now = at("2026-12-23T09:00:00Z");
    const seen = await bank(days, (request, response) => { if (request.url!.includes("90d")) response.end(file(days.slice(-60))); else if (broken) response.writeHead(503).end("later"); else response.end(file(days)); });
    await expect(fetchRates({ now })).rejects.toThrow("The European Central Bank answered with 503 instead of its rates. It will be asked again.");
    expect(await one("2026-12-23", "USD")).toMatchObject({ from: "2026-12-22" });
    expect(await one("2010-05-05", "USD")).toBe("later");
    broken = false;
    await fetchRates({ now });
    expect(seen.asked).toEqual([SHORT, LONG, LONG]);
  });
  it("reads all the years again after a break that the last days do not bridge", async () => {
    const all = daysOf("2026-01-02", "2026-12-22"), seen = await bank([[FIRST, { USD: "1.1789" }], ...all]);
    const until = (last: string) => keepRates([{ day: FIRST, currency: "EUR", rate: "1" }, ...all.filter(([day]) => day <= last).map(([day]) => ({ day, currency: "USD", rate: "1.05" }))]), now = at("2026-12-23T09:00:00Z");
    await until("2026-08-14"); await fetchRates({ now });
    expect(seen.asked).toEqual([LONG]);
    // Close enough to try with the short file, which then turns out to begin later than it used to.
    await sql("delete from frondsight.rates where day > '2026-10-09'"); forgetRates(); seen.asked.length = 0;
    holder.__frondsightOutside = undefined;
    const other = await bank([[FIRST, { USD: "1.1789" }], ...all], (request, response) => { response.end(file(request.url!.includes("90d") ? all.slice(-20) : all)); });
    await fetchRates({ now });
    expect(other.asked).toEqual([SHORT, LONG]);
    expect((await sql("select count(distinct day) as days from frondsight.rates where day >= '2026-01-01'"))[0].days).toBe(all.length);
  });
  it("never writes over a rate that amounts were counted by", async () => {
    await keepRates([{ day: "2026-12-22", currency: "USD", rate: "1.069" }]);
    expect(await keepRates([{ day: "2026-12-22", currency: "USD", rate: "1.5" }, { day: "2026-12-22", currency: "SEK", rate: "11.2555" }])).toBe(1);
    expect(await sql("select currency, rate::text from frondsight.rates order by 1")).toEqual([{ currency: "SEK", rate: "11.2555" }, { currency: "USD", rate: "1.069" }]);
  });
  it("can happen twice at the same moment", async () => {
    await bank([[FIRST, { USD: "1.1789" }], ...daysOf("2026-09-01", "2026-12-22")]);
    const both = await Promise.all([1, 2].map(() => fetchRates({ now: at("2026-12-23T09:00:00Z") })));
    expect(both[0].added + both[1].added).toBe((await sql("select count(*) as n from frondsight.rates"))[0].n);
  });
  it("says what went wrong, and keeps nothing of it", async () => {
    const answers: [RequestListener, string][] = [
      [(_, response) => { response.writeHead(200, { "content-type": "text/html" }).end("<html><body>We are working on it</body></html>"); }, "something else than its rates"],
      [(_, response) => { response.end(); }, "something else than its rates"],
      [(_, response) => { response.end(file(daysOf("2026-12-01", "2026-12-22")).slice(0, -60)); }, "broke off"],
      [(_, response) => { response.writeHead(302, { location: "https://elsewhere.example.com/" }).end(); }, "could not be asked for its rates. This address leads on to"],
      [(_, response) => { response.end("x".repeat(1_000_001)); }, "could not be asked for its rates. The answer was too large."],
      [(_, response) => { response.destroy(); }, "could not be asked for its rates."],
    ];
    for (const [serve, text] of answers) { await bank([], serve); await expect(fetchRates({ now: at("2026-12-23T09:00:00Z") }), text).rejects.toThrow(text); }
    expect(await ratesHere()).toBeNull();
  });
  it("stops when the time of a chore is up", async () => {
    await bank([], (_, response) => { response.write("<"); });
    const began = performance.now();
    await expect(fetchRates({ now: at("2026-12-23T09:00:00Z"), signal: AbortSignal.timeout(300) })).rejects.toThrow();
    expect(performance.now() - began).toBeLessThan(3_000);
  });
  it("goes to the bank and to nobody else", () => { for (const address of [EVERY_DAY, LAST_DAYS]) expect(address).toMatch(/^https:\/\/www\.ecb\.europa\.eu\/stats\/eurofxref\/[a-z0-9-]+\.xml$/); });
});

describe("the rate for a day", () => {
  const some = (days: Day[]) => keepRates([{ day: FIRST, currency: "EUR", rate: "1" }, ...days.flatMap(([day, rates]) => Object.entries(rates).map(([currency, rate]) => ({ day, currency, rate: String(rate) })))]);
  it("is the last one that was told before it began", async () => {
    await some([["2026-12-17", { USD: "1.07" }], ["2026-12-18", { USD: "1.08" }], ["2026-12-21", { USD: "1.09" }], ["2026-12-22", { USD: "1.10" }]]);
    const rate = await ratesFor(["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"], ["USD", "EUR"]);
    expect(["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"].map(day => rate(day, "USD"))).toEqual([
      { rate: "1.07", from: "2026-12-17" }, { rate: "1.08", from: "2026-12-18" }, { rate: "1.08", from: "2026-12-18" }, { rate: "1.08", from: "2026-12-18" }, { rate: "1.09", from: "2026-12-21" }, { rate: "1.10", from: "2026-12-22" }]);
    expect(rate("2026-12-20", "EUR")).toEqual({ rate: "1", from: "2026-12-18" });
  });
  it("is still to come when the bank has told it and it is not here", async () => {
    expect(await one("2026-12-23", "USD")).toBe("later");
    await some([["2026-12-21", { USD: "1.09" }]]); forgetRates();
    // Tuesday has Monday's. For Wednesday that of Tuesday counts, and nobody has asked for it yet.
    expect(await one("2026-12-22", "USD")).toMatchObject({ from: "2026-12-21" });
    expect(await one("2026-12-23", "USD")).toBe("later");
    await some([["2026-12-22", { USD: "1.10" }]]); forgetRates();
    expect(await one("2026-12-23", "USD")).toMatchObject({ rate: "1.10" });
  });
  it("does not remember for long that it was not there", async () => {
    await some([["2026-12-21", { USD: "1.09" }]]);
    expect(await one("2026-12-23", "USD")).toBe("later");
    // Another process has fetched it, and this one knows nothing about that for up to ten seconds.
    await sql("insert into frondsight.rates values ('2026-12-22', 'USD', 1.10)");
    expect(await one("2026-12-23", "USD")).toBe("later");
    (globalThis as unknown as { __frondsightRates: { until: number } }).__frondsightRates.until = 0;
    expect(await one("2026-12-23", "USD")).toMatchObject({ rate: "1.10" });
  });
  it("is missing for a currency that the bank does not tell, or no longer", async () => {
    await some([["2022-02-28", { RUB: "115.4842", USD: "1.1199" }], ["2022-03-01", { RUB: "117.201", USD: "1.1162" }], ...daysOf("2022-03-02", "2022-04-01")]);
    expect(await one("2022-03-02", "RUB")).toMatchObject({ rate: "117.201" });
    expect(await one("2022-03-11", "RUB")).toMatchObject({ rate: "117.201" });
    expect(await one("2022-03-12", "RUB")).toBe("none");
    expect(await one("2022-03-10", "KWD")).toBe("none");
    expect(await one("1998-06-01", "USD")).toBe("none");
    expect(await one("not a day", "USD")).toBe("none");
    expect((await ratesFor([], []))("2022-03-10", "USD")).toBe("none");
  });
  it("waits for all the years where only the last days are here", async () => {
    await keepRates(daysOf("2026-09-24", "2026-12-22").flatMap(([day, { USD }]) => [{ day, currency: "USD", rate: String(USD) }]));
    expect(await one("2026-09-25", "USD")).toMatchObject({ from: "2026-09-24" });
    expect(await one("2026-09-24", "USD")).toBe("later");
    // Its last rate can be from a day before the first one here.
    expect(await one("2026-09-29", "BGN")).toBe("later");
    expect(await one("2026-10-29", "BGN")).toBe("none");
  });
  it("comes over the connection of whoever holds a transaction", async () => {
    await some([["2026-12-21", { USD: "1.09" }]]);
    let asked = 0;
    const found = await tx(async db => (await ratesFor(["2026-12-22"], ["USD"], { query: (text, values) => { asked++; return db.query(text, values); } }))("2026-12-22", "USD"));
    expect(found).toMatchObject({ rate: "1.09" });
    expect(asked).toBe(2);
    await ratesFor(["2026-12-22"], ["USD", "EUR"], { query: () => { throw new Error("It was asked again."); } });
  });
  it("is the newest one for a price", async () => {
    await some([["2026-12-18", { USD: "1.08" }], ["2026-12-22", { USD: "1.069" }], ["2026-12-01", { SEK: "11" }]]);
    expect(await rateNow("USD", at("2026-12-22T18:00:00Z"))).toEqual({ rate: "1.069", from: "2026-12-22" });
    expect(await rateNow("USD", at("2026-12-21T18:00:00Z"))).toEqual({ rate: "1.08", from: "2026-12-18" });
    expect(await rateNow("SEK", at("2026-12-22T18:00:00Z"))).toBeNull();
    expect(await rateNow("EUR", at("2026-12-22T18:00:00Z"))).toMatchObject({ rate: "1" });
  });
});

describe("the chore", () => {
  const paidIn = (site: string, currency: string) => sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency) values ($1, now(), 'paid', 'server', 49, $2)", [site, currency]);
  const run = () => chore.run(null, { state: {}, now: at("2026-12-23T09:00:00Z"), signal: AbortSignal.timeout(20_000) });
  it("calls whoever waits for the first rates, and nobody afterwards", async () => {
    await bank([[FIRST, { USD: "1.1789" }], ...daysOf("2026-09-01", "2026-12-22")]); await makeSite("s1", { convert: true }); await paidIn("s1", "USD"); const put = () => sql("insert into frondsight.chores (id, site_id, next_at) values ('money', 's1', '2100-01-01') on conflict (id, coalesce(site_id, '')) do update set next_at = excluded.next_at");
    const due = async () => (await sql("select next_at < '2100-01-01' as due from frondsight.chores where id = 'money'"))[0].due;
    await put(); await run(); expect(await due()).toBe(true);
    await put(); await run(); expect(await due()).toBe(false);
  });
  it("asks nobody on an install of your own until somebody wants it", async () => {
    const seen = await bank([[FIRST, { USD: "1.1789" }], ...daysOf("2026-09-01", "2026-12-22")]);
    await makeSite("s1"); await paidIn("s1", "USD"); await run();
    await makeSite("gone", { convert: true, closed_at: new Date() }); await paidIn("gone", "USD"); await run();
    await makeSite("s2", { convert: true, currency: "EUR" }); await paidIn("s2", "EUR"); await run();
    expect(seen.asked).toEqual([]);
    await paidIn("s2", "USD"); await run();
    expect(seen.asked).toEqual([SHORT, LONG]);
    expect(chore).toMatchObject({ outside: true, sites: null });
  });
  it("asks for everybody where many share an install", async () => {
    const back = hostedOn();
    try { const seen = await bank([[FIRST, { USD: "1.1789" }], ...daysOf("2026-09-01", "2026-12-22")]); await run(); expect(seen.asked).toEqual([SHORT, LONG]); } finally { back(); }
  });
});
