import { callOut, OutsideProblem, type Answer } from "../core/outside.ts";
import type { Site } from "../core/sites.ts";
import { count } from "../format.ts";
import type { PathGuide } from "./guides.ts";
import { TRIAL, TRIAL_BROWSER, TRIED } from "./path.ts";

/**
 * Goes the way that a visit would go: asks the site of a customer for the script, and sends a visit there that is counted nowhere.
 * It says what came of it, and never shows what somebody else's server answered.
 */
export interface Tried { tone: "success" | "warning" | "danger"; title: string; text?: string; /** What was asked, and what the answer was. */ steps: { asked: string; said: string }[] }
type Way = Pick<PathGuide, "src" | "api" | "blind" | "refused">;

/** The address of a site as somebody types it. It has to be one that the site is known to have, or this would be a way to call anybody. */
export function siteAddress(text: string, hostnames: readonly string[]): string {
  const typed = text.trim(), url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`), host = url?.hostname ?? "";
  if (!typed || !url || !/^https?:$/.test(url.protocol) || !host) throw new Error("Write the address of your site, such as www.example.com.");
  if (hostnames.length && !hostnames.some(name => host === name || host.endsWith(`.${name}`))) throw new Error(`${host} is not a domain of this site. Add it under Site first.`);
  return url.origin;
}

const BUSY = "Try again in a minute.", LEAVE = "Leave the two addresses out of whatever does that, such as the check whether somebody is signed in.";
/** The line at the top of every file of the script. Where something took the comments out, it is known by what it writes into the console, or by the switch that it reads from an address. */
const OURS = /FrondSight, MIT|\[frondsight\]|frondsight=\(ignore/;
/** What stands against the script, or null when it is ours and a browser runs it. */
function wrongScript(answer: Answer, asked: string): Omit<Tried, "steps"> | null {
  const { status, headers } = answer, text = answer.text(), kind = headers.get("content-type") ?? "";
  if (status === 404 || status === 410) return { tone: "danger", title: `There is nothing at ${asked} yet`, text: "Put the text in its place, publish your site, and test again." };
  if (status === 502 || status === 504) return { tone: "danger", title: "Your server gets no answer from FrondSight", text: "The address in the text was cut off, or your server may not call others. Copy the text again, and look into its log." };
  if (status >= 500) return { tone: "danger", title: `Your site answers with an error (${status})`, text: "The log of your server says which one." };
  if (status === 429) return { tone: "danger", title: "Your site had too much to do", text: BUSY };
  if (status === 401 || status === 403) return { tone: "warning", title: `Something in front of your site turned our test away (${status})`, text: `That can be a page for signing in, or a guard against programs. Open ${asked} in a private window of your browser. When code shows up there, your visitors get it too.` };
  if (status !== 200) return { tone: "danger", title: `Your site answers with ${status}, and not with the script`, text: "Something else answers at this address. Put the text before it." };
  const ours = !/^\s*</.test(text) && OURS.test(text), led = new URL(answer.address);
  if (!ours && led.pathname !== new URL(asked).pathname) return { tone: "danger", title: `Your site leads on to ${led.origin}${led.pathname}`.slice(0, 200), text: LEAVE };
  if (!ours) return { tone: "danger", title: "Something answers there, but it is not our script", text: "Often a rule that answers every address with the same page comes first. Put the text before it." };
  // Browsers take a script of any kind, unless a site forbids it.
  if (/nosniff/i.test(headers.get("x-content-type-options") ?? "") && !/javascript/i.test(kind)) return { tone: "danger", title: "The script arrives, and no browser runs it", text: `Your site sends it as ${kind.split(";")[0].slice(0, 60) || "nothing in particular"} and tells browsers to take that seriously. It has to go out with Content-Type: text/javascript.` };
  return null;
}
function wrongVisit(status: number, asked: string, { blind, refused }: Way): Omit<Tried, "steps"> {
  if (status === TRIED.fine) return { tone: "success", title: "Visits arrive through your site", text: "The script loads from there, and a visit of ours came through. It was not counted." };
  if (status === TRIED.key) return { tone: "danger", title: "Your site sends an old key", text: "Copy the text for your server again. Its address holds the key." };
  if (status === TRIED.address) return { tone: "warning", title: "Visits arrive, but your server does not say who is visiting", text: `So there is no region, and everybody with the same browser counts as one visitor. ${blind ?? "Your server has to send the address in X-Frondsight-Address. Behind a proxy, it finds it in X-Forwarded-For."}` };
  if (status === TRIED.browser) return { tone: "danger", title: "Visits arrive without the name of the browser", text: "FrondSight takes them for a program and counts none of them. Send User-Agent along, as the browser sent it." };
  if (status === TRIED.body) return { tone: "danger", title: "Visits arrive empty", text: "Your server has to send the body along, as it came." };
  if (status === TRIED.cookies) return { tone: "warning", title: "Visits arrive, and the cookies of your visitors with them", text: "FrondSight throws them away, but they are nobody else's business. Leave out Cookie and Authorization." };
  if (status === 404) return { tone: "danger", title: "The script loads, but visits go nowhere", text: `There is nothing at ${asked} that takes them. The text passes on two addresses, and this is the second one.` };
  if (status === 405) return { tone: "danger", title: "The script loads, but visits are turned away (405)", text: `Your server only answers questions at ${asked}. It has to take POST there as well.` };
  if (status === 502 || status === 504) return { tone: "danger", title: "Your server gets no answer from FrondSight", text: `The script came from a copy. ${BUSY}` };
  if (status === 429 || status === 503) return { tone: "danger", title: "There was too much to do just now", text: BUSY };
  if (status >= 500) return { tone: "danger", title: `Your site answers a visit with an error (${status})`, text: "The log of your server says which one." };
  if (status >= 400) return { tone: "danger", title: `The script loads, but your site turns visits away (${status})`, text: refused ?? "Often that is a guard against forged forms. Leave this address out of it." };
  return { tone: "danger", title: `Something else takes the visits (${status})`, text: `The answer from ${asked} is not ours. Put the text before whatever answers there now.` };
}

/** `outside` is for somebody who may not look around in the own network of an install: whoever may change a site also says which domains it has. */
export async function tryPath(site: Pick<Site, "id" | "hostnames">, way: Way, address: string, limit = 8_000, outside?: true): Promise<Tried> {
  const origin = siteAddress(address, site.hostnames), steps: Tried["steps"] = [];
  const ask = async (method: "GET" | "POST", url: string, body?: string) => {
    const from = Date.now(), step = { asked: `${method} ${url}`, said: "no answer" }; steps.push(step);
    // The cookie is made up. It says whether real ones would leave the site.
    const answer = await callOut(url, { method, body, guard: outside, timeout: limit, most: 200_000, follow: method === "GET" ? 3 : 0, headers: { "user-agent": TRIAL_BROWSER, accept: "*/*", ...(body ? { "content-type": "text/plain;charset=UTF-8", origin: new URL(url).origin, "sec-fetch-site": "same-origin", cookie: "frondsight_trial=1" } : {}) } });
    step.said = `${answer.status} after ${count(Date.now() - from)} ms`; return answer;
  };
  try {
    const src = `${origin}${way.src}`, script = await ask("GET", src), wrong = wrongScript(script, src); if (wrong) return { ...wrong, steps };
    // example.com often leads on to www.example.com, and the visits go there as well.
    const api = new URL(way.api, script.address).href; return { ...wrongVisit((await ask("POST", api, JSON.stringify({ s: site.id, n: TRIAL }))).status, api, way), steps };
  } catch (error) {
    if (!(error instanceof OutsideProblem)) throw error;
    if (error.why === "elsewhere") { steps.at(-1)!.said = "leads on"; return { tone: "danger", steps, title: "Your site leads on to another address", text: `${error.message.replace(" Give that one instead.", "")} ${LEAVE}` }; }
    const host = new URL(origin).hostname; return { tone: "danger", steps, ...(error.why === "silent" ? { title: "Your site did not answer in time", text: BUSY } : error.why === "unknown" ? { title: `There is no site at ${host}`, text: "Check the address for typing mistakes." } : error.why === "certificate" ? { title: `The certificate of ${host} is not valid`, text: "Browsers load nothing from there either." } : { title: "Your site could not be asked", text: outside && error.why === "private" ? "This address leads into your own network, so only an admin can test it." : error.message }) };
  }
}
