import { randomUUID } from "node:crypto";
import { billingSettings } from "../operator.ts";

/**
 * Speaks to the operator's own Stripe account, where plans are paid. Customers' accounts are read in `lib/stripe`, with another
 * key and another client. The version is pinned, so what an answer looks like never changes because somebody presses a button
 * in Stripe.
 */
export const VERSION = "2026-09-30.endive";
/** Something that is only read has to be quick. A change can take as long as the bank of the customer does. */
const READ = 20_000, CHANGE = 60_000;

export class StripeError extends Error {
  /** 0 when there was no answer. Then nobody knows whether something was done. */ readonly status: number;
  /** Stripe's own word for the problem, such as `resource_missing`. */ readonly code?: string;
  /** The right that a restricted key lacks, such as `invoice_write`. */ readonly right?: string;
  constructor(message: string, status: number, code?: string, right?: string) { super(message); this.name = "StripeError"; this.status = status; this.code = code; this.right = right; }
}
/** An id that Stripe does not know, or that is gone. A key of another account sees exactly the same, so this alone never ends a plan. */
export const isMissing = (error: unknown): boolean => error instanceof StripeError && error.code === "resource_missing";
/** It can pass by itself: no answer, somebody else at the same object, too many requests, or trouble at Stripe. Of a change nobody knows then whether it was made. */
export const canPass = (error: unknown): boolean => error instanceof StripeError && (!error.status || error.status === 409 || error.status === 429 || error.status >= 500);

export type Params = { [name: string]: Params | Params[] | string[] | string | number | boolean | undefined };

/** { items: [{ price: "x" }] } is `items[0][price]=x`. What is undefined is left out, and an empty text empties a field. */
function form(params: Params): string {
  const list = new URLSearchParams();
  const add = (name: string, value: unknown) => {
    if (value === undefined) return;
    if (value && typeof value === "object") for (const [key, part] of Object.entries(value)) add(name ? `${name}[${key}]` : key, part);
    else list.append(name, String(value));
  };
  add("", params);
  return list.toString();
}

/** Stripe repeats a part of the key in some of its messages, and they end up in the log. */
const hide = (text: string) => text.replace(/\b[a-z]{2}_(?:live|test)_[A-Za-z0-9*]+/g, "the key").slice(0, 400);

async function request(method: "GET" | "POST" | "DELETE", path: string, params: Params = {}): Promise<any> {
  const { key, address } = billingSettings(), text = form(params), what = `${method} ${path}`;
  if (!key) throw new StripeError("BILLING_STRIPE_KEY is not set.", 401);
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`, "stripe-version": VERSION, "user-agent": "FrondSight",
    // The second try sends the same one, so that Stripe never does twice what is meant once.
    ...(method === "POST" ? { "idempotency-key": randomUUID(), "content-type": "application/x-www-form-urlencoded" } : {}),
  };
  for (let tries = 1; ; tries++) {
    let problem: StripeError, late = false;
    try {
      const response = await fetch(`${address}${path}${method !== "POST" && text ? `?${text}` : ""}`, { method, headers, body: method === "POST" ? text : undefined, signal: AbortSignal.timeout(method === "GET" ? READ : CHANGE), redirect: "error" });
      const body: any = await response.json().catch(error => { if (response.ok) throw error; });
      if (response.ok) return body;
      const said = body?.error, message = typeof said?.message === "string" ? hide(said.message) : "no reason given";
      problem = new StripeError(`${what} was refused with ${response.status}: ${message}`, response.status, said?.code ?? said?.type, response.status === 403 ? /\brak_(\w+)/.exec(said?.message)?.[1] : undefined);
    } catch (error) {
      late = (error as Error)?.name === "TimeoutError";
      const cause = (error as { cause?: Error })?.cause;
      problem = new StripeError(`${what} got no answer: ${late ? "it took too long" : cause?.message || (error as Error)?.message || error}`, 0);
    }
    // Whoever has waited for so long does not wait as long again.
    if (tries > 1 || late || !canPass(problem)) throw problem;
    await new Promise(resolve => setTimeout(resolve, 400 + Math.random() * 400));
  }
}

export const stripe = {
  get: (path: string, params?: Params) => request("GET", path, params),
  post: (path: string, params?: Params) => request("POST", path, params),
  delete: (path: string) => request("DELETE", path),
  /** Every page of a list, the newest first. */
  async all(path: string, params: Params = {}): Promise<any[]> {
    const found: any[] = [];
    for (;;) {
      const page = await request("GET", path, { ...params, limit: 100, starting_after: found.at(-1)?.id });
      found.push(...page.data);
      if (!page.has_more || !page.data.length) return found;
    }
  },
};
