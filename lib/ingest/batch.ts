import { parse } from "../api/http.ts";
import { hosted } from "../core/env.ts";
import { isBusy } from "../core/gate.ts";
import { forgetSite, siteById } from "../core/sites.ts";
import { isOpenDemo } from "../demo/open.ts";
import { launching } from "../usage/launch.ts";
import { clientIp } from "./client.ts";
import { inHitLine, inTurn, isGone, once, type Patience } from "./lines.ts";
import type { BrowserHit } from "./names.ts";
import { addressGroup, hitLimit, limitKey, limits, warnFull } from "./ratelimit.ts";
import { isApp, recordBrowserHit, whoSends, type HitAnswer, type HitResult } from "./record.ts";

/**
 * What an app on a phone sends. It comes without a key, because whoever takes an app apart has its key, so it can do no more than
 * a page: no amounts, and nobody is moved to another account. A phone is often without a network, so an app can keep its
 * messages and send them together, as a list of the same messages that a page sends one by one. A list costs as much of every
 * limit as its messages would. Each of them is taken or refused by itself. When the answer is 429 or 503, or never arrives, the
 * app sends the whole list again later, and what was stored already counts once.
 */
export const LIST = 100, SINGLE_BYTES = 16_384, LIST_BYTES = 65_536;
export const isList = (text: string) => /^\s*\[/.test(text);

export interface ListAnswer { answer: HitAnswer | "rate-limited"; /** One for each message, in their order. `why` says what is wrong with it, or what of it was left out. */ answers?: { answer: HitResult; why?: string }[]; why?: string }
type Message = BrowserHit & { s: string };
const NO_LIST: ListAnswer = { answer: "invalid", why: `A list holds 1 to ${LIST} messages, all of them for one site.` };

function listOf(text: string): Message[] | null {
  const list = parse(text) as Partial<Message>[] | undefined, site = Array.isArray(list) ? list[0]?.s : undefined;
  return typeof site === "string" && site.length <= 80 && list!.length <= LIST && list!.every(hit => hit && typeof hit === "object" && hit.s === site) ? list as Message[] : null;
}

/** The first message is counted against the limit of the address already, before anything was read. */
export async function takeList(text: string, headers: Headers): Promise<ListAnswer> {
  const list = listOf(text);
  if (!list) return NO_LIST;
  if (!limits.hits.allow(addressGroup(clientIp(headers)), list.length - 1)) return { answer: "rate-limited" };
  const now = new Date(), [first] = list;
  if (!hosted()) return inTurn(whoSends(first, headers), () => take(list, headers, now));
  // Only the text waits for its turn, as with a single message.
  try { return await inHitLine(first.s, whoSends(first, headers), patient => take(listOf(text)!, headers, now, patient), Math.ceil(text.length / SINGLE_BYTES)); }
  catch (error) { if (!isBusy(error)) throw error; return { answer: "busy" }; }
}

async function take(list: Message[], headers: Headers, now: Date, patient: Patience = once): Promise<ListAnswer> {
  if (isOpenDemo(list[0].s)) return { answer: "ok", answers: list.map(() => ({ answer: "ok" })) };
  const site = await patient(() => siteById(list[0].s));
  if (!site) return { answer: "unknown-site" };
  const launch = await patient(() => launching(site.workspace_id, now));
  if (!hitLimit(launch).allow(limitKey(site), list.length)) { warnFull(site.id, now.getTime(), launch); return { answer: "site-full" }; }
  const answers: NonNullable<ListAnswer["answers"]> = [], age = (hit: Message) => (typeof hit.ago === "number" ? hit.ago : 0);
  try {
    // The oldest first, because a visit grows with every page.
    for (const [at, hit] of [...list.entries()].sort(([, a], [, b]) => age(b) - age(a))) {
      const told: string[] = [], answer = isApp(hit) ? await recordBrowserHit(site, hit, headers, now, patient, told) : "invalid";
      if (!isApp(hit)) told.push("Only an app sends a list. Its messages come from an address such as app://com.example.shop/pricing.");
      answers[at] = { answer, ...(told.length && { why: told.join(" ") }) };
    }
  } catch (error) { if (!isGone(error)) throw error; forgetSite(site.id); return { answer: "unknown-site" }; }
  return { answer: "ok", answers };
}
