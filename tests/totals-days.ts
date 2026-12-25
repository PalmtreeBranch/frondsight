import type { Site } from "../lib/core/sites.ts";
import { at, insert } from "./helpers.ts";

/** Made-up visits for the tests of totals by day. All of them are on the site s1. */
export const NOW = at("2026-12-23T12:00:00Z"), ZONE = "Europe/Stockholm";

/** The same chance every time. */
const dice = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let visit = 0;
/** One visit with its pages, and events as names: those that begin with "+" were told by a server about its account. */
export async function came(when: string | Date, over: Record<string, unknown> = {}, pages = ["/"], events: string[] = [], minutes = 5) {
  const n = ++visit, begin = new Date(when), id = uuid(n), visitor = (over.visitor_id as string) ?? `v${n}`, end = new Date(begin.getTime() + minutes * 60_000);
  await insert("sessions", { site_id: "s1", id, visitor_id: visitor, started_at: begin, last_at: end, pageviews: pages.length, custom_events: events.filter(name => name[0] !== "+").length, entry_path: pages[0], exit_path: pages.at(-1), channel: "Direct", auto_channel: "Direct", country: "SE", device: "Desktop", browser: "Firefox", os: "Linux", ...over });
  for (const [i, path] of pages.entries()) await insert("events", { site_id: "s1", ts: new Date(begin.getTime() + (i * minutes * 60_000) / pages.length), name: "$pageview", source: "browser", path, session_id: id, visitor_id: visitor, user_id: over.user_id, account_id: over.account_id });
  for (const name of events) await insert("events", { site_id: "s1", ts: end, name: name.replace("+", ""), ...(name[0] === "+" ? { source: "server", account_id: over.account_id } : { source: "browser", session_id: id, visitor_id: visitor, user_id: over.user_id, account_id: over.account_id }) });
  return id;
}
/** Some days with visits of every kind: people who come twice, who sign in, several pages, over midnight, an account that is left out. */
export async function world(first = "2026-10-20", days = 12, visits = 24) {
  const roll = dice(11), one = <T>(list: T[]) => list[Math.floor(roll() * list.length)];
  for (const [id, excluded] of [["acme", false], ["ours", true]] as const) { await insert("accounts", { site_id: "s1", id, excluded }); await insert("users", { site_id: "s1", id: `u-${id}`, account_id: id }); }
  for (let day = 0; day < days; day++) for (let i = 0; i < (day % 5 === 3 ? 6 : visits); i++) {
    const start = new Date(at(`${first}T00:00:00Z`).getTime() + day * 86_400_000 + roll() * 86_400_000), who = roll(), source = one([{ channel: "Direct", auto_channel: "Direct" }, { channel: "Organic Search", auto_channel: "Organic Search", referrer_host: "google.com" }, { channel: "Referral", auto_channel: "Referral", referrer_host: "news.example.com" }, { channel: "Email", auto_channel: "Email", utm_source: "news", utm_medium: "email", utm_campaign: one(["may", "june"]) }]);
    const account = who < 0.15 ? { account_id: "acme", user_id: "u-acme" } : who < 0.2 ? { account_id: "ours", user_id: "u-ours" } : {};
    await came(start, { visitor_id: `v${day}-${Math.floor(roll() * visits * 0.8)}`, ...source, ...account, country: one(["SE", "NO", null]), device: one(["Desktop", "Mobile"]), browser: one(["Firefox", "Safari"]), os: one(["Linux", "iOS"]) }, Array.from({ length: 1 + Math.floor(roll() * 3) }, () => one(["/", "/pricing", "/docs"])),
      [...(roll() < 0.3 ? ["clicked"] : []), ...(roll() < 0.1 ? ["paid"] : []), ...(account.account_id === "acme" && roll() < 0.7 ? [one(["+exported", "+clicked", "+paid"])] : [])], one([0, 5, 25]));
  }
}
/** As it is now, and not as it was some seconds ago. */
export const site = async (): Promise<Site> => { const { siteById, forgetSite } = await import("../lib/core/sites.ts"); forgetSite("s1"); return (await siteById("s1"))!; };
