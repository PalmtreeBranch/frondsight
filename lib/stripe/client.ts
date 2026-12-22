/**
 * Reads from Stripe, and has no way to write: every request here is a GET. The version is pinned, so what an answer looks
 * like never changes because somebody presses a button in Stripe.
 */
const VERSION = "2026-12-16.endive", TRIES = 5, WAIT = 30_000, PAGE = "100";

export class StripeProblem extends Error {
  readonly status: number; /** The right that is missing, or what Stripe calls the problem. */ readonly reason: string | null;
  constructor(message: string, status: number, reason: string | null = null) { super(message); this.name = "StripeProblem"; this.status = status; this.reason = reason; }
}

/** What the key has to be allowed to read, in the words Stripe uses on the page where it is made. */
export const RIGHTS = [
  { id: "charge_read", name: "Charges and refunds", path: "/v1/charges" }, { id: "checkout_session_read", name: "Checkout Sessions", path: "/v1/checkout/sessions" },
  { id: "customer_read", name: "Customers", path: "/v1/customers" }, { id: "event_read", name: "Events", path: "/v1/events" },
  { id: "invoice_read", name: "Invoices", path: "/v1/invoices" }, { id: "plan_read", name: "Prices", path: "/v1/prices" },
  { id: "product_read", name: "Products", path: "/v1/products" }, { id: "subscription_read", name: "Subscriptions", path: "/v1/subscriptions" },
] as const;
const rightFor = (path: string) => RIGHTS.find(right => right.path === `/v1/${path.split("/")[2]}` || (path.startsWith("/v1/checkout") && right.id === "checkout_session_read"))
  ?? RIGHTS.find(right => right.id === ({ refunds: "charge_read", invoice_payments: "invoice_read", subscription_items: "subscription_read" } as Record<string, string>)[path.split("/")[2]]);

type Params = Record<string, string | string[] | undefined>;
export interface StripeClient {
  get(path: string, params?: Params): Promise<any>;
  /** The newest first, a hundred at a time, starting after the one with this id. */
  pages(path: string, params?: Params, after?: string | null): AsyncGenerator<any[]>;
  all(path: string, params?: Params): Promise<any[]>;
  /** The time by Stripe's clock, because this machine's may be wrong and Stripe is asked what happened after a moment. */
  now(): number;
}

const address = () => (process.env.STRIPE_API_URL || "https://api.stripe.com").replace(/\/$/, "");
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function query(params: Params): string {
  const list = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) list.append(name, item);
  const text = list.toString();
  return text && `?${text}`;
}

export function stripeClient(key: string, wait = pause): StripeClient {
  let ahead = 0;
  async function get(path: string, params: Params = {}): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined, body: any, problem = "Stripe did not answer.";
      try {
        response = await fetch(`${address()}${path}${query(params)}`, { headers: { authorization: `Bearer ${key}`, "stripe-version": VERSION, "user-agent": "FrondSight" }, signal: AbortSignal.timeout(WAIT), redirect: "error" });
        const clock = Date.parse(response.headers.get("date") ?? "");
        if (clock) ahead = clock - Date.now();
        body = await response.json();
        if (response.ok) return body;
        problem = typeof body?.error?.message === "string" ? body.error.message : `Stripe answered with ${response.status}.`;
      } catch (error) { if (response && response.status < 500 && !response.ok) problem = `Stripe answered with ${response.status}.`; else problem = `Stripe could not be reached: ${error instanceof Error ? (error.cause as Error)?.message || error.message : error}`; }
      const status = response && !response.ok ? response.status : 0;
      if (status === 401) throw new StripeProblem("Stripe does not know this key any more. It was deleted or replaced over there. Make a new one and paste it here.", 401);
      if (status === 403) {
        const right = rightFor(path);
        // A key can also be tied to addresses that this server does not have. Then Stripe's own words say it best.
        throw right && /permission|rak_/i.test(problem) ? new StripeProblem(`The key may not read ${right.name}. Set that to Read in Stripe, on the page of the key.`, 403, right.id) : new StripeProblem(hide(problem), 403);
      }
      // 409 means that somebody else is changing the same thing just now. Everything else below 500 stays wrong however often it is asked.
      if (attempt >= TRIES || (status && status !== 429 && status !== 409 && status < 500)) throw new StripeProblem(hide(problem), status, body?.error?.code ?? null);
      const asked = Number(response?.headers.get("retry-after"));
      await wait(asked > 0 ? Math.min(asked, 60) * 1000 : 500 * 2 ** attempt * (.75 + Math.random() / 2));
    }
  }
  async function* pages(path: string, params: Params = {}, after?: string | null): AsyncGenerator<any[]> {
    for (let last = after; ;) {
      const page = await get(path, { limit: PAGE, ...params, starting_after: last || undefined }), data: any[] = page.data ?? [];
      if (data.length) yield data;
      if (!page.has_more || !data.length) return;
      last = data[data.length - 1].id;
    }
  }
  return { get, pages, now: () => Date.now() + ahead, async all(path, params) { const found: any[] = []; for await (const page of pages(path, params)) found.push(...page); return found; } };
}

/** Stripe repeats part of the key in some of its messages, and this one is shown on a page and written to the log. */
const hide = (text: string) => text.replace(/\b[a-z]{2}_(?:live|test)_[A-Za-z0-9*]+/g, "the key").slice(0, 300);
