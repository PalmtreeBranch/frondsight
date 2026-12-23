import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { sign } from "../lib/core/signature.ts";
import { PaymentProblem } from "../lib/payments/ask.ts";
import { paddle } from "../lib/payments/paddle.ts";
import { polar } from "../lib/payments/polar.ts";
import { nothing, type Link, type PaymentProvider, type Told, type Whose } from "../lib/payments/types.ts";
import { toMinor } from "../lib/stripe/amounts.ts";
import { example, FakePaddle, FakePolar, type FakeProvider } from "./fake-providers.ts";

const NOW = new Date("2026-12-23T12:00:00Z"), expected = example("expected");
let fakes: FakeProvider[] = [], waited: number[] = [];
beforeEach(() => {
  waited = [];
  (globalThis as { __frondsightTurns?: unknown }).__frondsightTurns = undefined;
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => fakes.map(fake => fake.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async ms => { waited.push(ms); } };
});
afterEach(async () => { await Promise.all(fakes.map(fake => fake.stop())); fakes = []; });
afterAll(() => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; });
const start = async <T extends FakeProvider>(fake: T): Promise<T> => { fakes.push(await fake.start()); return fake; };
const link = (key: string, more: Partial<Link> = {}): Link => ({ key, secret: null, settings: {}, test: false, ...more });
const message = (data: unknown, headers: Record<string, string> = {}) => ({ headers: new Headers(headers), body: typeof data === "string" ? data : JSON.stringify(data) });
/** Everything a provider has, page after page until it says that there is no more. */
async function all(provider: PaymentProvider, to: Link, place: string | null = null, options: { since?: Date; now?: Date } = {}) {
  const told = nothing(), places: string[] = [];
  for (let page = 0; page < 500; page++) {
    const said = await provider.list(to, place, { now: NOW, ...options });
    for (const name of Object.keys(told) as (keyof Told)[]) (told[name] as unknown[]).push(...said.told[name]);
    places.push(place = said.place); await said.stored?.();
    if (said.done) return { told, place, places };
  }
  throw new Error("It never ends.");
}
const problem = async (run: Promise<unknown>) => { try { await run; } catch (error) { if (error instanceof PaymentProblem) return error; throw error; } throw new Error("Nothing went wrong."); };

const minor = (amount: number, currency: string) => toMinor(amount, currency), iso = (value: unknown) => (typeof value === "string" && /^\d{4}-.*Z$/.test(value) ? new Date(value).toISOString() : value);
/** What our reader makes of an example, in the words of the sheet that the example came with. */
function inWords(told: Told) {
  const [payment] = told.payments, [refund] = told.refunds, [sub] = told.subscriptions, account = ({ external, hints }: Whose) => [external, ...hints].find(id => id?.startsWith("acct_")) ?? null;
  if (payment) return { id: payment.id, minor: minor(payment.amount, payment.currency), currency: payment.currency, at: payment.at.toISOString(), customer: payment.customer, subscription: payment.subscription, visit: payment.visit, externalId: account(payment) };
  if (refund?.state === "done") return { id: refund.id, minor: -minor(refund.amount, refund.currency!), currency: refund.currency, at: refund.at.toISOString(), payment: refund.payment, customer: refund.customer };
  if (sub) return { id: sub.id, status: sub.status, currency: sub.currency, monthlyMinor: minor(sub.monthly, sub.currency), plan: sub.products[0].name, startedAt: sub.startedAt.toISOString(), trialEndsAt: sub.trialEndsAt?.toISOString() ?? null, endsAt: sub.endsAt?.toISOString() ?? null, endedAt: sub.endedAt?.toISOString() ?? null, customer: sub.customer, visit: sub.visit, externalId: account(sub) };
  return {};
}
const asSheet = ({ kind, why, reason, billed, externalId, movedFrom, importedFrom, canceledAt, visit, ...entry }: any) => (kind === "nothing" ? {} : { ...Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, iso(value)])), ...(kind === "refund" ? {} : { visit: visit?.slice(9) ?? null, externalId: externalId ?? null }) });
const billsOf = (told: Told) => told.bills.map(bill => ({ at: bill.at.toISOString(), monthlyMinor: bill.monthly === null ? null : minor(bill.monthly, bill.currency) }));
const namesFor = (provider: string) => Object.keys(expected).filter(name => name.startsWith(`${provider}-`) && !name.endsWith("-list") && !/key|error/.test(name)).map(name => name.slice(provider.length + 1));
const signed = example("signatures").cases as { provider: string; note: string; secret: string[]; headers: Record<string, string>; body?: string; file?: string }[];
/** The bytes that were signed: the example the way the sheet wrote it down. */
const bodyOf = ({ provider, body, file }: (typeof signed)[number]) => body ?? `${JSON.stringify(example(provider)[file!], null, 2)}\n`;
const timeOfCase = (headers: Record<string, string>) => Number(headers["webhook-timestamp"] ?? /ts=(\d+)/.exec(headers["paddle-signature"])![1]) * 1000;
describe.each([polar, paddle].map(provider => [provider.name, provider] as const))("signatures of %s", (_, provider) => {
  const cases = signed.filter(item => item.provider === provider.id);
  it("knows its own messages, and none that somebody changed, kept or made up", () => {
    expect(cases.length).toBeGreaterThan(3);
    for (const item of cases) {
      const body = bodyOf(item), at = timeOfCase(item.headers), to = link("x", { secret: item.secret.join("") }), verify = (over: { body?: string; headers?: Record<string, string>; now?: number; to?: Link } = {}) => provider.verify(message(over.body ?? body, over.headers ?? item.headers), over.to ?? to, over.now ?? at);
      expect(verify(), item.note).toMatchObject({ timed: true });
      expect(verify({ now: at + 299_000 }), item.note).not.toBeNull();
      expect(verify({ now: at + 301_000 }), item.note).toBeNull();
      expect(verify({ now: at - 301_000 }), item.note).toBeNull();
      expect(verify({ body: `${body} ` }), item.note).toBeNull();
      expect(verify({ headers: {} }), item.note).toBeNull();
      expect(verify({ to: link("x", { secret: item.secret.join("").replace(/.{12}$/, "aaaaaaaaaaaa") }) }), item.note).toBeNull();
      for (const secret of [null, "", "whsec_"]) expect(verify({ to: link("x", { secret }) }), item.note).toBeNull();
    }
  });
  it("does not take an empty key for a secret, nor a signature without one", () => {
    const at = Math.floor(NOW.getTime() / 1000), body = "{}", id = "m1", polarHeaders = { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${sign("", `${id}.${at}.${body}`, "base64")}` }, paddleHeaders = { "paddle-signature": `ts=${at};h1=${sign("", `${at}:${body}`)}` };
    for (const secret of [null, "", "whsec_", " "]) for (const headers of [polarHeaders, paddleHeaders]) expect(provider.verify(message(body, headers), link("x", { secret }), NOW.getTime())).toBeNull();
  });
});

describe("Polar", () => {
  const files = example("polar"), read = (name: string) => polar.read(message(files[name]), link("x"));
  it.each(namesFor("polar"))("reads %s as the sheet does", name => {
    const told = read(name);
    expect(told.unread).toEqual([]);
    if (name === "order.refunded-partial") return expect([told.payments.length, told.refunds.length]).toEqual([1, 0]);
    expect(inWords(told)).toEqual(asSheet(expected[`polar-${name}`]));
    expect(billsOf(told)).toEqual((expected[`polar-${name}`].billed ?? []).map((bill: any) => ({ ...bill, at: iso(bill.at) })));
  });
});

describe("Paddle", () => {
  const files = example("paddle"), read = (name: string) => paddle.read(message(files[name]), link("x"));
  it.each(namesFor("paddle"))("reads %s as the sheet does", name => {
    // The answer to a question about one subscription is no message.
    const told = name.startsWith("subscription-get") ? paddle.read(message({ event_type: "subscription.updated", data: files[name].data }), link("x")) : read(name), sheet = asSheet(expected[`paddle-${name}`]);
    expect(told.unread).toEqual([]);
    expect(inWords(told)).toEqual(sheet);
    expect(billsOf(told)).toEqual((expected[`paddle-${name}`].billed ?? []).map((bill: any) => ({ ...bill, at: iso(bill.at) })));
  });
});
