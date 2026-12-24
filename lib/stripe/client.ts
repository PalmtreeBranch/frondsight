/**
 * Reads from Stripe, and has no way to write: every request here is a GET. The version is pinned, so what an answer looks
 * like never changes because somebody presses a button in Stripe.
 */
import { hosted } from "../core/env.ts";
import { outgoingIp, supportEmail } from "../operator.ts";
import { printable } from "../operator-notes.ts";
import { listOf } from "./amounts.ts";

const VERSION = "2026-12-16.endive", TRIES = 5, WAIT = 30_000, PAGE = "100";
/** The last version in which a charge says which invoice it paid. Since then Stripe has to be asked about each payment. */
export const NAMES_INVOICE = "2025-02-24.acacia";
/** So many bytes are read in one turn on a hosted install. A hundred things on which somebody has written all that Stripe takes can be more than that, and whoever reads them reads for everybody else as well. */
const MUCH = 32e6;

export class StripeProblem extends Error {
  readonly status: number; /** The right that is missing, or what Stripe calls the problem. */ readonly reason: string | null; /** What one turn may take was used up before there was an answer. */ readonly late: boolean;
  constructor(message: string, status: number, reason: string | null = null, late = false) { super(message); this.name = "StripeProblem"; this.status = status; this.reason = reason; this.late = late; }
  /** Whether a person has to do something before asking again is of any use. */
  get lasting(): boolean { return this.status === 401 || this.status === 403 || this.reason === "unreadable"; }
}

/** Stripe repeats part of the key in some of its messages, and those are shown on a page and written to the log. */
export const hide = (text: string) => printable(text.replace(/(?:[a-z]{2}_(?:live|test)|whsec)_[\w*]*(?:[.\u2026]+[\w*]+)?/g, "the key")).slice(0, 300);

/** What the key has to be allowed to read, in the words Stripe uses on the page where it is made. It also works without the two in `SPARE`, and then says what is missing. */
export const RIGHTS = [
  { id: "charge_read", name: "Charges and refunds", path: "/v1/charges" }, { id: "checkout_session_read", name: "Checkout Sessions", path: "/v1/checkout/sessions" },
  { id: "customer_read", name: "Customers", path: "/v1/customers" }, { id: "event_read", name: "Events", path: "/v1/events" },
  { id: "invoice_read", name: "Invoices", path: "/v1/invoices" }, { id: "plan_read", name: "Prices", path: "/v1/prices" },
  { id: "product_read", name: "Products", path: "/v1/products" }, { id: "subscription_read", name: "Subscriptions", path: "/v1/subscriptions" },
  { id: "dispute_read", name: "Payment Disputes", path: "/v1/disputes" },
] as const;
export const SPARE: readonly string[] = ["customer_read", "dispute_read"];
const rightFor = (path: string) => RIGHTS.find(right => right.path === `/v1/${path.split("/")[2]}` || (path.startsWith("/v1/checkout") && right.id === "checkout_session_read"))
  ?? RIGHTS.find(right => right.id === ({ refunds: "charge_read", invoice_payments: "invoice_read", subscription_items: "subscription_read" } as Record<string, string>)[path.split("/")[2]]);

export type Params = Record<string, string | string[] | undefined>;
export interface StripeClient {
  get(path: string, params?: Params, version?: string): Promise<any>;
  /** The newest first, a hundred at a time, starting after the one with this id. */
  pages(path: string, params?: Params, after?: string | null, version?: string): AsyncGenerator<any[]>;
  all(path: string, params?: Params): Promise<any[]>;
  /** The time by Stripe's clock, because this machine's may be wrong and Stripe is asked what happened after a moment. */
  now(): number;
}

/** Where a list goes on: after the last thing in it that can be named. */
export const lastId = (items: any[]): string | undefined => items.findLast(item => typeof item.id === "string" && item.id)?.id;

const address = () => (process.env.STRIPE_API_URL || "https://api.stripe.com").replace(/\/$/, "");
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function query(params: Params): string {
  const list = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) list.append(name, item);
  const text = list.toString();
  return text && `?${text}`;
}

/** `until` is when all of it has to be over, by performance.now(). Whoever waits for this, on a page or in a line of others, does not wait for five tries of half a minute. `most` is how many bytes all answers together may have. */
export function stripeClient(key: string, wait = pause, until = Infinity, most = hosted() ? MUCH : Infinity): StripeClient {
  let ahead = 0, got = 0;
  const over = () => new StripeProblem("Stripe took too long to answer.", 0, null, true);
  async function get(path: string, params: Params = {}, version = VERSION): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined, body: any, problem: string;
      const left = until - performance.now();
      if (left <= 0) throw over();
      try {
        response = await fetch(`${address()}${path}${query(params)}`, { headers: { authorization: `Bearer ${key}`, "stripe-version": version, "user-agent": "FrondSight" }, signal: AbortSignal.timeout(Math.ceil(Math.min(WAIT, left))), redirect: "error" });
        const clock = Date.parse(response.headers.get("date") ?? "");
        if (clock) ahead = clock - Date.now();
        const parts: Uint8Array[] = [];
        for await (const part of response.body ?? []) { if ((got += part.length) > most) throw new StripeProblem(`Stripe sent more at once than can be read here. Write to ${supportEmail()}.`, 0, null, true); parts.push(part); }
        body = JSON.parse(Buffer.concat(parts).toString());
        if (response.ok) return body;
        problem = (typeof body?.error?.message === "string" && hide(body.error.message)) || `Stripe answered with ${response.status}.`;
      } catch (error) {
        if (error instanceof StripeProblem) throw error;
        if (left < WAIT && (error as Error)?.name === "TimeoutError") throw over();
        if (response && response.status < 500 && !response.ok) problem = `Stripe answered with ${response.status}.`; else problem = hide(`Stripe could not be reached: ${error instanceof Error ? (error.cause as Error)?.message || error.message : error}`);
      }
      const status = response && !response.ok ? response.status : 0;
      if (status === 401) throw new StripeProblem("Stripe does not know this key any more. It was deleted or replaced over there. Make a new one and paste it here.", 401);
      if (status === 403) {
        const right = rightFor(path);
        // A key can also be tied to addresses that this server does not have. Then Stripe's own words say it best.
        throw right && /permission|rak_/i.test(problem) ? new StripeProblem(`The key may not read ${right.name}. Set that to Read in Stripe, on the page of the key.`, 403, right.id) : new StripeProblem(`${problem}${hosted() && outgoingIp() ? ` This service calls from ${outgoingIp()}.` : ""}`, 403);
      }
      const asked = Number(response?.headers.get("retry-after")), rest = asked > 0 ? Math.min(asked, 60) * 1000 : 500 * 2 ** attempt * (.75 + Math.random() / 2), late = performance.now() + rest >= until;
      // 409 means that somebody else is changing the same thing just now. Everything else below 500 stays wrong however often it is asked.
      const wrong = status > 0 && status !== 429 && status !== 409 && status < 500;
      if (attempt >= TRIES || wrong || late) {
        // Why the network failed is about this server, and nothing that a customer can put right.
        if (hosted() && !status) { console.error(`[frondsight] ${problem}`); problem = "Stripe could not be reached."; }
        throw new StripeProblem(problem, status, typeof body?.error?.code === "string" ? body.error.code : null, late && !wrong);
      }
      await wait(rest);
    }
  }
  async function* pages(path: string, params: Params = {}, after?: string | null, version?: string): AsyncGenerator<any[]> {
    for (let last = after; ;) {
      const page = await get(path, { limit: PAGE, ...params, starting_after: last || undefined }, version), data = listOf(page?.data), next = lastId(data);
      if (data.length) yield data;
      if (!page?.has_more || !data.length) return;
      // Otherwise the same page would come again and again.
      if (!next || next === last) throw new StripeProblem("Stripe sent a list that does not go on.", 0);
      last = next;
    }
  }
  return { get, pages, now: () => Date.now() + ahead, async all(path, params) { const found: any[] = []; for await (const page of pages(path, params)) found.push(...page); return found; } };
}
