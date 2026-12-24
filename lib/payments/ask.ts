/**
 * Asking a provider: in turn, so that nobody is asked more often than it allows, again after a while when it is busy, and
 * with an end. What goes wrong comes out as a `PaymentProblem`, in words for the page on which the key was pasted.
 */
import { askedToWait, callOut, OutsideProblem, type Answer, type Outside } from "../core/outside.ts";
import { sha256 } from "../core/secret.ts";

/**
 * `key`: the key does not work, or not any more. `rights`: it may not read something. `writes`: it may do more than read.
 * `shop`: the address or the settings of the shop are wrong. `busy`: too many questions, `wait` says for how long. `down`:
 * no answer, or a broken one. `strange`: an answer that is none, such as a page for people.
 * With the first four, asking again changes nothing until somebody does something.
 */
export type Trouble = "key" | "rights" | "writes" | "shop" | "busy" | "down" | "strange";
export class PaymentProblem extends Error {
  readonly why: Trouble; /** Milliseconds to wait, when the other side said so. */ readonly wait: number | null; /** The status of an answer that was not expected. */ readonly status: number | null;
  constructor(why: Trouble, message: string, wait: number | null = null, status: number | null = null) { super(message); this.name = "PaymentProblem"; this.why = why; this.wait = wait; this.status = status; }
  /** Whether a person has to do something before asking again is of any use. */
  get lasting(): boolean { return this.why === "key" || this.why === "rights" || this.why === "writes" || this.why === "shop"; }
}

export const because = (error: unknown, why: Trouble): boolean => error instanceof PaymentProblem && error.why === why;
/** After a question about one thing by its number: it is not there. Whatever else went wrong goes on. */
export function notThere(error: unknown): false { if (error instanceof PaymentProblem && error.status === 404) return false; throw error; }

/** What becomes of a question that nobody answered. Whoever waits in front of a page has nothing here yet that would ask by itself. */
export const later = (soon = false) => (soon ? "Try again in a few minutes." : "It is asked again by itself.");

interface Line { next: number; held: number }
const lines = (): Map<string, Line> => ((globalThis as unknown as { __frondsightTurns?: Map<string, Line> }).__frondsightTurns ??= new Map());
function lineOf(name: string): Line {
  const all = lines(), now = Date.now();
  // One for each key that was ever asked with would never end.
  if (all.size > 1_000) for (const [other, line] of all) if (Math.max(line.next, line.held) < now) all.delete(other);
  const line = all.get(name) ?? { next: 0, held: 0 };
  all.set(name, line);
  return line;
}
export const rest = (ms: number, signal?: AbortSignal): Promise<void> => {
  const wait = (globalThis as unknown as { __frondsightOutside?: Outside }).__frondsightOutside?.wait;
  if (wait) return wait(ms);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms), stop = () => { clearTimeout(timer); reject(signal!.reason); };
    if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
  });
};
/** Waits until it is this one's turn. `first` goes to the front, because a person is waiting for it. */
async function turn(name: string, perMinute: number, first: boolean, signal?: AbortSignal) {
  for (const line = lineOf(name), gap = 60_000 / perMinute; ;) {
    const now = Date.now(), at = Math.max(now, line.held, first ? 0 : line.next);
    line.next = Math.max(line.next, now) + gap;
    if (at > now) await rest(at - now, signal);
    // Somebody was told to wait in the meantime, and that goes for everybody in the line.
    if (line.held <= at) return;
  }
}

/** A line for each key, without the key in it. */
export const lineFor = (provider: string, key: string) => `${provider} ${sha256(key).slice(0, 16)}`;

/** Whom to ask, and how often. */
export interface Service {
  /** The name for people. */ name: string;
  /** Everybody who uses the same line shares its pace: one for a whole provider that counts by our address, or one for each key. */ line: string;
  perMinute: number;
  /** The only hosts that may be called. Leave it out for an address that somebody typed: that one goes through the guard. */ hosts?: readonly string[];
  headers: Record<string, string>;
}
export interface Question {
  method?: "GET" | "POST" | "DELETE"; body?: string; headers?: Record<string, string>; signal?: AbortSignal;
  /** Reading the past takes at most half of the pace, so that what is new does not wait for it. */ past?: boolean;
  /** Somebody looks at a page and waits: to the front, and no long tries. */ soon?: boolean;
  most?: number; timeout?: number; tries?: number;
}

const TRIES = 5, LONG = 90_000;
/** Asks until there is an answer that says something, and gives it whatever its status is. */
export async function ask(service: Service, address: string, { method = "GET", body, headers, signal, past = false, soon = false, most = 8_000_000, timeout = soon ? 10_000 : 30_000, tries = soon ? 2 : TRIES }: Question = {}): Promise<Answer> {
  for (let attempt = 1; ; attempt++) {
    if (past) await turn(`${service.line} past`, service.perMinute / 2, false, signal);
    await turn(service.line, service.perMinute, soon, signal);
    let answer: Answer | undefined, problem: unknown;
    try { answer = await callOut(address, { method, body, headers: { accept: "application/json", ...service.headers, ...headers }, signal, most, timeout, ...(service.hosts ? { ours: true, hosts: service.hosts } : {}) }); }
    catch (error) { if (signal?.aborted) throw signal.reason; problem = error; }
    if (answer && answer.status !== 429 && answer.status < 500) return answer;
    const asked = answer ? askedToWait(answer.headers) : undefined, own = 500 * 2 ** attempt * (.75 + Math.random() / 2);
    // Everybody else in the line would only make it longer.
    if (answer?.status === 429) { const line = lineOf(service.line); line.held = Math.max(line.held, Date.now() + Math.min(asked ?? own, 10 * 60_000)); }
    // Whoever typed the address can put these right, and asking again cannot.
    if (problem instanceof OutsideProblem && !["silent", "strange"].includes(problem.why)) throw new PaymentProblem(service.hosts ? "down" : "shop", problem.message);
    if (problem && !(problem instanceof OutsideProblem)) throw problem;
    if (attempt >= tries || (asked ?? 0) > (soon ? 5_000 : LONG)) {
      if (answer?.status === 429) throw new PaymentProblem("busy", `${service.name} got too many questions at once. ${soon ? later(true) : "It goes on by itself in a few minutes."}`, asked ?? null);
      throw new PaymentProblem("down", answer ? `${service.name} has trouble of its own at the moment (${answer.status}). ${later(soon)}` : `${service.name} could not be reached. ${later(soon)}`, asked ?? null, answer?.status ?? null);
    }
    await rest(asked ?? own, signal);
  }
}

/** How many of something a server manages at once. What it could not manage is remembered, so that a turn that was cut off does not ask for as much again. */
const sizes = (): Map<string, number> => ((globalThis as unknown as { __frondsightSizes?: Map<string, number> }).__frondsightSizes ??= new Map());
export const sizeFor = (line: string, most: number): number => Math.min(most, sizes().get(line) ?? most);
export function askForLess(line: string, size: number, least: number): number {
  const all = sizes(), less = Math.max(least, Math.floor(size / 2));
  if (all.size > 5_000) all.clear();
  all.set(line, less);
  return less;
}

/** What is in an answer. A page for people in its place comes from something that stands between us and the provider. */
export function jsonOf(name: string, answer: Answer): any {
  try { const said = answer.json(); if (said && typeof said === "object") return said; } catch { /* not JSON */ }
  throw new PaymentProblem("strange", `${name} answered with something that is no data. If that goes on, something stands in between, such as a firewall.`);
}
