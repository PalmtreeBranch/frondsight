import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { pool } from "../lib/core/db.ts";
import { withLease } from "../lib/core/lease.ts";
import { siteById } from "../lib/core/sites.ts";
import { tellOperator } from "../lib/operator-notes.ts";
import { careForWorkspaces } from "../lib/workspace/care.ts";
import { closeOver, closeSite, closeWorkspace, LONG, removeClosed, reopenSite, reopenWorkspace } from "../lib/workspace/close.ts";
import { tellGone, writeToAdmins } from "../lib/workspace/notices.ts";
import { WORKSPACE, type WorkspaceRow } from "../lib/workspace/standing.ts";

/** What stands at Stripe. Care learns of it only through billing, which asks there and writes the answer down. */
interface Plan { status: string; plan?: string; events?: number; period_end?: Date; cancel_at?: Date | null; past_due_since?: Date | null; /** The card is refused from then on. */ broken?: boolean }
const stripe = vi.hoisted(() => ({ told: [] as string[], plans: new Map<string, any>(), /** Throws when Stripe cannot be reached, or lets something happen first. */ before: (async () => {}) as (what: string, workspace: string) => Promise<unknown> }));
vi.mock("../lib/billing/billing.ts", async original => {
  const { sql } = await import("../lib/core/db.ts"), { forgetStanding } = await import("../lib/workspace/standing.ts");
  const write = async (id: string) => {
    const plan: Plan | undefined = stripe.plans.get(id);
    if (!plan) return;
    const { status, plan: name = "growth", events = 500_000, period_end = null, cancel_at = null, past_due_since = null } = plan, runs = ["active", "trialing"].includes(status);
    await sql(`insert into frondsight.billing as b (workspace_id, customer_id, subscription_id, plan, interval, events, status, period_end, cancel_at, past_due_since) values ($1::uuid, 'cus_' || $1::uuid, 'sub_' || $1::uuid, $2, 'month', $3, $4, $5, $6, $7)
      on conflict (workspace_id) do update set customer_id = excluded.customer_id, subscription_id = excluded.subscription_id, plan = excluded.plan, interval = 'month', events = excluded.events, status = excluded.status, period_end = excluded.period_end, cancel_at = excluded.cancel_at, past_due_since = excluded.past_due_since, checkout_id = case when $8 then null else b.checkout_id end`, [id, name, events, status, period_end, cancel_at, past_due_since, runs]);
    if (runs) await sql("update frondsight.workspaces set ended_at = null where id = $1", [id]);
    forgetStanding(id);
  };
  const ask = (what: string, change: (plan: Plan) => void = () => {}) => async (id: string) => { stripe.told.push(what); await stripe.before(what, id); const plan = stripe.plans.get(id); if (plan) change(plan); await write(id); };
  return {
    ...await original<object>(), refreshSubscription: ask("refresh"), closeCheckout: ask("checkout"), cancelPlan: ask("cancel", plan => { if (["active", "trialing"].includes(plan.status)) plan.cancel_at = plan.period_end; }), endSubscription: ask("end", plan => { plan.status = "canceled"; }),
    repairSubscriptions: async (now: Date) => {
      await stripe.before("repair", "");
      for (const [id, plan] of stripe.plans as Map<string, Plan>) {
        if (["active", "trialing"].includes(plan.status) && plan.period_end! <= now) {
          if (plan.cancel_at) plan.status = "canceled"; else { plan.status = plan.broken ? "past_due" : "active"; if (plan.broken) plan.past_due_since = now; plan.period_end = new Date(plan.period_end!); plan.period_end.setUTCMonth(plan.period_end.getUTCMonth() + 1); }
        }
        await write(id);
      }
    },
  };
});

const watch = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../lib/watch.ts", () => ({ watchServer: watch }));
/** How full the disk of the server is. From 70 percent on no room is made for a launch. */
const disk = vi.hoisted(() => ({ share: 90 }));
vi.mock("../lib/core/disks.ts", () => ({ disks: async () => [{ place: ".data", size: 1e12, share: disk.share }] }));

let box: Mailbox, off = () => {};
beforeAll(async () => { box = await openMailbox(); });
beforeEach(async () => {
  await reset(); disk.share = 90; box.letters.length = 0; box.refuse = () => false; stripe.told.length = 0; stripe.plans.clear(); stripe.before = async () => {};
  off = hostedOn({ SMTP_URL: box.url }); for (const what of ["warn", "error"] as const) vi.spyOn(console, what).mockImplementation(() => {});
});
afterEach(() => {
  // A round goes on when something fails in it, so a mistake in our own code shows only in the log.
  const ours = vi.mocked(console.error).mock.calls.flat().map(String).filter(text => /Cannot read|is not a function|is not iterable|Invalid (time|date)/i.test(text));
  off(); vi.unstubAllEnvs(); vi.restoreAllMocks(); expect(ours).toEqual([]);
});
afterAll(async () => { await box.close(); await stop(); });

const NOW = at("2027-03-05T14:32:00Z"), DAY = 86_400_000, after = (days: number, from = NOW) => new Date(from.getTime() + days * DAY), before = (days: number) => after(-days), day = (at: Date) => at.toISOString().slice(0, 10);
const count = async (table: string, where = "true") => (await sql<{ n: number }>(`select count(*) as n from frondsight.${table} where ${where}`))[0].n;
const row = async (id: string) => (await sql<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [id]))[0];
/** Somebody becomes one more admin of a workspace. */
const join = async (workspace: string, email = "jo@example.com", role: "admin" | "viewer" = "admin") => (await makeMember(email, role, workspace)).id;
/** What came since the last look, by who got it. */
const mail = () => box.letters.splice(0).map(letter => `${letter.to}: ${letter.headers.subject}`);
const old = { created_at: before(40), trial_ends_at: before(26) };
/** One round, at a moment that the test chooses. */
const care = (now = NOW) => careForWorkspaces(now);
/** Lets something happen once, right after a statement like this one was answered and before the code goes on. */
function during(text: RegExp, happens: () => Promise<unknown>) {
  const real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>; let done = false;
  vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { const answer = await real(...args); if (!done && text.test(String(args[0]))) { done = true; await happens(); } return answer; }) as never);
}

/** Mail goes to a server that refuses every line of this kind, and repeats it in what it says, as real ones do. */
async function strict(line: RegExp) {
  const server = createServer(socket => { socket.on("error", () => {}).on("data", said => { socket.write(line.test(String(said)) ? `550 no to ${String(said).trim()}\r\n` : "250 fine\r\n"); }).write("220 hello\r\n"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); process.env.SMTP_URL = `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`; return server;
}
/** Lets time pass for the code, which otherwise takes a moment for everything. Gives back what makes it later by so many minutes. */
function slowly() {
  const real = Date.now; let late = 0; vi.spyOn(Date, "now").mockImplementation(() => real() + late * 60_000); return (minutes: number) => { late += minutes; };
}
/** Something that is being written down when `work` begins. It is done as soon as somebody waits for it. */
async function beside(writes: [text: string, ...values: unknown[]][], work: () => Promise<unknown>) {
  const client = await pool().connect(); let running: Promise<unknown> | undefined;
  try {
    await client.query("begin"); for (const [text, ...values] of writes) await client.query(text, values); running = work();
    for (let waits = 0; !waits;) waits = (await sql("select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"))[0].n;
    await client.query("commit");
  } finally { client.release(); await running; }
}

/**
 * The process dies at the `n`-th statement that writes: neither that one nor anything after it reaches the database, and a
 * transaction that was open is taken back, as when a connection breaks. Gives back whether it came that far.
 */
async function dying(n: number, work: () => Promise<unknown>): Promise<boolean> {
  const real = pg.Client.prototype.query as (...args: unknown[]) => unknown; let asked = 0, dead = false;
  const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
    if ((dead ||= /^\s*(insert|update|delete|with|commit)/.test(text) && ++asked === n) && text !== "rollback") throw new Error("This process is gone.");
    return real.apply(this, args);
  } as never);
  try { await work().catch(() => {}); } finally { spy.mockRestore(); }
  return dead;
}

describe("a message to the admins", () => {
  /** What one admin reads, taken apart: the subject, the first paragraph, the points, and where the link goes. Every one of them stands in the HTML too, and the ending is always the same. */
  async function read(id: string, kind: string, facts?: Record<string, string>) { await join(id); return again(id, kind, facts); }
  /** The same person reads one more. */
  async function again(id: string, kind: string, facts?: Record<string, string>) { expect(await writeToAdmins(id, kind, facts, undefined, NOW)).toBe(true); return letter(id); }
  function letter(id: string, are = "are") {
    const [{ headers, text, html, to }] = box.letters.splice(0), [said, end] = text.split(/\n+--\n/), [, intro, rest = ""] = /^([^]*?)\n\n([^]*)$/.exec(said) ?? [, said], points = rest.split("\n").filter(line => line.startsWith("- ")).map(line => line.slice(2)), link = /^(.+): https:\/\/stats\.example\.com\/workspace\/(\S+)\?tab=(\w+)$/m.exec(rest);
    expect(to).toEqual(["jo@example.com"]); expect(headers["reply-to"]).toBe("support@example.com"); if (link) expect(link[2]).toBe(id);
    expect(end.trimEnd()).toBe(`You get this because you ${are} an admin of the workspace "Acme". Acme AB, Example Street 1, 111 22 Stockholm, Sweden\nPrivacy: https://stats.example.com/privacy`);
    for (const part of [headers.subject, intro, ...points.flatMap(point => point.split(/ \((https:.+)\)$/)), link?.[1] ?? ""]) expect(html).toContain(part!.replace(/"/g, "&quot;"));
    return [headers.subject, intro, points, link ? `${link[1]} (${link[3]})` : undefined];
  }
  const TAKEN = (until: string) => `Visits and events are still taken in until ${until}, so nothing is missing if you choose a plan before then.`, KEPT = (until: string) => [`The data is kept until ${until}. Then it is deleted.`, "Until then you can download it on the Data tab."];
  const OUTSIDE = "If these events are not yours, write to support@example.com. The id of a site can be read by everybody, so somebody else may be sending them.";

  it("says when the trial ends and what comes after it", async () => {
    const id = await workspaceIn("trial", { trial_ends_at: after(3), created_at: before(11) }), site = await makeSite("s1", { workspace_id: id, currency: "EUR", timezone: "America/Los_Angeles" }), CHOOSE = "Choose a plan before 8 March 2027, and everything goes on as it is. Without one nobody can read the reports from then on.", rest = [CHOOSE, TAKEN("22 March 2027"), ...KEPT("7 May 2027")], subject = 'The trial of "Acme" ends on 8 March 2027';
    await makeSite("s2", { workspace_id: id, currency: "SEK" }); await makeSite("s3", { workspace_id: id }); await sql("update frondsight.sites set closed_at = now() where id = 's3'");
    const paid = (site_id: string, account_id: string, days: number, revenue: number, currency: string) => insert("events", { site_id, ts: before(days), name: "payment", source: "stripe", account_id, revenue, currency }); await insert("accounts", { site_id: "s1", id: "a", created_at: before(5), first_seen_at: before(5) });
    for (const [i, days] of [.1, 1, 1, 9].entries()) await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `v${i}`, started_at: before(days), last_at: before(days), pageviews: 1 }); await insert("sessions", { id: randomUUID(), site_id: "s3", visitor_id: "v", started_at: before(1), last_at: before(1), pageviews: 1 });
    await paid("s1", "a", 2, 1_200, "EUR"); await paid("s1", "a", 1, 40, "EUR"); await paid("s2", "b", 1, 90.5, "SEK"); await paid("s1", "old", 40, 5_000, "EUR"); for (let days = 0; days <= 11; days++) await insert("usage", { workspace_id: id, day: day(before(days)), events: 3_150 });
    const PACE = "At this pace you have about 95,000 events a month. The plan with 100,000 events holds that, and costs €5 a month, without VAT."; expect(site).toBeTruthy();
    expect(await read(id, "trial-ending")).toEqual([subject, `In 11 days FrondSight saw 4 visits, 1 new account, 2 new customers and EUR 1,240 and SEK 90.50 in revenue. ${PACE}`, rest, "Choose a plan (plan)"]);
    // What is nothing is left out, and so is a size as long as nobody can tell which one fits.
    await sql("delete from frondsight.events"); await sql("delete from frondsight.accounts"); await sql("delete from frondsight.sessions where site_id = 's1' and started_at < $1", [before(2)]); await sql("delete from frondsight.usage where day < $1", [day(before(1))]);
    expect((await again(id, "trial-ending"))[1]).toBe("In one day FrondSight saw 3 visits."); await sql("delete from frondsight.sessions"); expect((await again(id, "trial-ending"))[1]).toBe("In one day FrondSight saw 6,300 events.");
    await sql("delete from frondsight.usage"); for (let days = 0; days <= 11; days++) await insert("usage", { workspace_id: id, day: day(before(days)), events: 1_000_000 }); expect((await again(id, "trial-ending"))[1]).toBe("In 11 days FrondSight saw 12,000,000 events. At this pace you have about 30,000,000 events a month. We have no price for that yet, so write to support@example.com.");
  });
  it("says where to begin when a trial has seen nothing", async () => {
    const id = await workspaceIn("trial", { trial_ends_at: after(3) }), subject = 'The trial of "Acme" ends on 8 March 2027', nothing = "Nothing has arrived yet, so there is nothing to show you.", rest = ["To go on after 8 March 2027, choose a plan. Without one nobody can read the reports from then on.", TAKEN("22 March 2027"), ...KEPT("7 May 2027")];
    expect(await read(id, "trial-ending")).toEqual([subject, nothing, [`Add your site. That takes a minute. (https://stats.example.com/new?workspace=${id})`, ...rest], "Choose a plan (plan)"]);
    await makeSite("late", { workspace_id: id, created_at: before(1) }); await makeSite("first", { workspace_id: id, created_at: before(2) }); await makeSite("gone", { workspace_id: id, created_at: before(3) }); await sql("update frondsight.sites set closed_at = now() where id = 'gone'");
    expect(await again(id, "trial-ending")).toEqual([subject, nothing, [
      "Connect your payments. That takes 5 minutes, and you see everything since your first sale. (https://stats.example.com/first/settings?tab=payments)", "Bring your history from another tool or from a file. That takes 5 minutes, and the rest happens in the background. (https://stats.example.com/first/import)",
      "Put the script on your site. That takes 10 minutes, and you see visits from then on. (https://stats.example.com/first/settings?tab=install)", ...rest], "Choose a plan (plan)"]);
  });
  it("goes out without what cannot be found out", async () => {
    const id = await workspaceIn("trial", { trial_ends_at: after(3), created_at: before(11) }); await insert("usage", { workspace_id: id, day: day(before(1)), events: 5 }); await makeSite("s1", { workspace_id: id, timezone: "Nowhere/None" });
    expect((await read(id, "trial-ending")).slice(1, 3)).toEqual(["Choose a plan before 8 March 2027, and everything goes on as it is. Without one nobody can read the reports from then on.", [TAKEN("22 March 2027"), ...KEPT("7 May 2027")]]); expect(vi.mocked(console.error).mock.calls.map(([first]) => first)).toEqual([`[frondsight] what the trial has seen of workspace ${id} is not in its mail:`]); vi.mocked(console.error).mockClear();
  });
  it("names days as they are in UTC, wherever the server stands", async () => {
    vi.stubEnv("TZ", "Pacific/Kiritimati"); expect(new Date("2027-03-08T12:00:00Z").getDate()).toBe(9);
    const id = await workspaceIn("trial", { trial_ends_at: at("2027-03-08T12:00:00Z") }); await join(id); await care(); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" ends on 8 March 2027']);
    expect(await sql("select kind, period from frondsight.notices")).toEqual([{ kind: "trial-ending", period: "2027-03-08" }]);
  });
  it("says what counts when a free plan ends", async () => {
    const free = { ...old, gift_plan: "scale", gift_until: after(7) }, subject = 'The free plan of "Acme" ends on 12 March 2027', first = '"Acme" has the plan with 1,000,000 events a month for free until 12 March 2027.', paid = " From then on the plan counts that you pay for, with ", LARGER = "If that is not enough, choose a larger plan before then.";
    expect(await read(await workspaceIn("active", free, { status: "canceled" }), "gift-ending")).toEqual([subject, `${first} Choose a plan before then, and everything goes on as it is. Without one nobody can read the reports from then on.`, [TAKEN("26 March 2027"), ...KEPT("11 May 2027")], "Choose a plan (plan)"]);
    expect(await read(await workspaceIn("active", free, { plan: "starter", events: 100_000 }), "gift-ending")).toEqual([subject, `${first}${paid}100,000 events a month.`, [LARGER], "See your plan (plan)"]);
    expect(await read(await workspaceIn("past_due", free, { past_due_since: before(1) }), "gift-ending")).toEqual([subject, `${first}${paid}500,000 events a month.`, ["A payment for it is open. Please pay it by 18 March 2027 at 14:32 UTC.", LARGER], "See your plan (plan)"]);
    expect(await read(await workspaceIn("trial", { ...free, trial_ends_at: after(11) }), "gift-ending")).toEqual([subject, `${first} From then on your trial goes on, until 16 March 2027.`, ["To go on after that, choose a plan."], "See your plan (plan)"]);
  });
  it("says until when a payment can be made up for", async () => {
    const subject = 'A payment for "Acme" did not go through', intro = "The payment for the plan with 500,000 events is open. Please pay it by 19 March 2027 at 14:32 UTC. Until then everything goes on as before.", PORTAL = "The Plan tab takes you to your invoices. There you can pay the open one, with the same card or another one.";
    expect(await read(await workspaceIn("past_due", old, { past_due_since: NOW }), "payment-failed")).toEqual([subject, intro, [PORTAL, "If it stays open, the plan ends and nobody can read the reports any more. Nothing more is charged then."], "Pay the invoice (plan)"]);
    // With a free plan beside it, the reports stay open.
    expect(await read(await workspaceIn("past_due", { ...old, gift_plan: "scale", gift_until: null }, { past_due_since: NOW }), "payment-failed")).toEqual([subject, intro, [PORTAL, "If it stays open, the plan ends. Nothing more is charged then."], "Pay the invoice (plan)"]);
  });
  it("says that the end has come, that collecting has stopped, and when everything is deleted", async () => {
    expect(await read(await workspaceIn("ended", { ...old, ended_at: NOW }), "ended")).toEqual(['The trial of "Acme" has ended', "It ended on 5 March 2027, and nobody can read the reports any more. They open again as soon as an admin chooses a plan.", [TAKEN("19 March 2027"), ...KEPT("4 May 2027")], "Choose a plan (plan)"]);
    expect((await read(await workspaceIn("ended", { ...old, ended_at: NOW }, { plan: "growth", events: 500_000, status: "canceled" }), "ended"))[0]).toBe('The plan of "Acme" has ended');
    expect(await read(await workspaceIn("ended", { ...old, ended_at: before(14) }), "stopped")).toEqual(['"Acme" takes in no more visits and events', "The trial ended on 19 February 2027, and there has been no plan since. What your sites and servers send from 5 March 2027 on is turned away, and will be missing.",
      ["As soon as an admin chooses a plan, the reports open again and everything is taken in as before.", ...KEPT("20 April 2027")], "Choose a plan (plan)"]);
    const points = (keep: string, gone: string) => [keep, "To take the data along, download it on the Data tab before then.", "Everybody's own account here is deleted with it, unless they are in another workspace too.", `Copies in our backups are gone 35 days after that at the latest, on ${gone}.`], KEEP = "To keep it, choose a plan before then.";
    const intro = (first: string, date: string) => `${first} On ${date} at 14:32 UTC we delete the workspace with everything in it: sites, visits, events, accounts and settings. That cannot be undone.`;
    expect(await read(await workspaceIn("ended", { ...old, ended_at: before(46) }), "deleting")).toEqual(['The data of "Acme" will be deleted on 19 March 2027', intro("The trial ended on 18 January 2027, and there has been no plan since.", "19 March 2027"), points(KEEP, "23 April 2027"), "Choose a plan (plan)"]);
    // Whoever is told late has a week all the same.
    expect(await read(await workspaceIn("ended", { ...old, ended_at: before(58) }), "deleting")).toEqual(['The data of "Acme" will be deleted on 12 March 2027', intro("The trial ended on 6 January 2027, and there has been no plan since.", "12 March 2027"), points(KEEP, "16 April 2027"), "Choose a plan (plan)"]);
    expect((await read(await workspaceIn("new", { created_at: before(46), trial_ends_at: before(46), ended_at: before(46) }), "deleting"))[1]).toBe(intro("The workspace has no plan.", "19 March 2027"));
    // A suspended one cannot buy anything.
    expect(await read(await workspaceIn("suspended", { ...old, ended_at: before(46) }), "deleting")).toEqual(['The data of "Acme" will be deleted on 19 March 2027', intro("The trial ended on 18 January 2027, and there has been no plan since.", "19 March 2027"),
      points("To keep it, write to support@example.com before then. The workspace is suspended, so no plan can be chosen.", "23 April 2027"), "Download the data (data)"]);
  });
  it("says what filled the month in each mail about a month that fills up", async () => {
    const starter = { plan: "starter", events: 100_000 }, said: Record<string, string[]> = {};
    for (const [kind, extra, times] of [["usage-80", {}, 1], ["usage-100", {}, 1.2], ["usage-full", {}, 4], ["usage-launch", { self_lifted_at: NOW }, 4]] as const) {
      const id = await workspaceIn("active", { ...old, ...extra }, starter), [a, b] = [`a-${kind}`, `b-${kind}`]; await makeSite(a, { workspace_id: id, name: "example.com" }); await makeSite(b, { workspace_id: id, name: "shop.example.com" });
      await insert("usage", { workspace_id: id, day: "2027-03-02", events: 82_000 * times, browser: 82_000 * times, bytes: 1_000 }); for (const [site_id, kinds, names] of [[a, { views: 30_000 * times, browser: 40_000 * times }, { scroll_50: 39_000 * times, cta: 1_000 * times }], [b, { views: 12_000 * times }, {}]] as const) await insert("usage_sites", { site_id, day: "2027-03-02", kinds, names });
      said[kind] = ((await read(id, kind))[2] as string[]).filter(line => line.includes("came from"));
    }
    const line = 'Most of them came from example.com (85%), and most of those were "scroll_50" (56%).'; expect(said).toEqual({ "usage-80": [line], "usage-100": [line], "usage-full": [line], "usage-launch": [line] });
  });
  it("says how much of a month is used up, where it stops, and which plan holds more", async () => {
    const using = async (events: number, plan: Record<string, unknown> | null, extra: Record<string, unknown> = {}, bytes = 0, browser = events) => { const id = await workspaceIn(plan ? "active" : "trial", { ...old, ...(plan ? {} : { trial_ends_at: after(3) }), ...extra }, plan ?? {}); await insert("usage", { workspace_id: id, day: "2027-03-02", events, browser, bytes, browser_bytes: browser ? bytes : 0 }); await insert("usage", { workspace_id: id, day: "2027-02-28", events: 5_000_000 }); return id; };
    const starter = { plan: "starter", events: 100_000 }, scale = { plan: "scale", events: 1_000_000 }, NEXT = "the plan with 500,000 events", COSTS = "It costs €12 a month, without VAT.", MOST = "the plan with 1,000,000 events", FOR = "It costs €19 a month, without VAT.", GUARD = "That is a guard against loops and abuse.", ASK = "For a larger plan than that, please write to support@example.com.";
    expect(await read(await using(82_345, starter), "usage-80")).toEqual(['"Acme" has used 82% of its events for this month', "Since the month began it has taken in 82,345 events, and the plan holds 100,000.",
      ["Nothing stops when there are more. We keep counting, and there is never a bill for extra use. Only at 300,000 events collecting stops until 1 April 2027.", `If there are going to be more every month, choose ${NEXT}. ${COSTS}`, OUTSIDE], "See your plan (plan)"]);
    expect(await read(await using(812_345, null), "usage-80")).toEqual(['"Acme" has used 81% of its events for this month', "Since the month began it has taken in 812,345 events, and the trial holds 1,000,000.",
      ["At 1,000,000 events visits are turned away until 1 April 2027.", `If there are going to be more every month, choose ${MOST}. ${FOR}`, OUTSIDE], "See your plan (plan)"]);
    expect(await read(await using(100_345, starter), "usage-100")).toEqual(['"Acme" has used up the events of its plan', "Since the month began it has taken in 100,345 events, and the plan holds 100,000. We keep counting, and there is never a bill for extra use.",
      [`Please choose ${NEXT}. ${COSTS}`, `At 300,000 events collecting stops until 1 April 2027. ${GUARD}`, OUTSIDE], "Choose a larger plan (plan)"]);
    expect((await read(await using(1_000_345, scale), "usage-100")).slice(2)).toEqual([[ASK, `At 3,000,000 events collecting stops until 1 April 2027. ${GUARD}`, OUTSIDE], "See your plan (plan)"]);
    const TURNED = "Visits, and everything else that browsers send, are turned away until 1 April 2027. They will be missing from the reports.", SERVERS = "What your servers send with a key and what is read from your databases still comes in, until it is that much by itself.", full = '"Acme" takes in no more visits until 1 April 2027';
    expect(await read(await using(1_500_000, {}), "usage-full")).toEqual([full, "Since the month began it has taken in 1,500,000 events. At 1,500,000 collecting stops, as a guard against loops and abuse.", [TURNED, SERVERS, `As soon as you choose ${MOST}, collecting goes on. ${FOR}`, OUTSIDE], "Choose a larger plan (plan)"]);
    // When the servers have filled it as well, nothing at all comes in, and nobody reads that something does.
    expect((await read(await using(1_500_000, {}, {}, 0, 0), "usage-full"))[2]).toEqual([TURNED, "So is what your servers send with a key, and what is read from your databases.", `As soon as you choose ${MOST}, collecting goes on. ${FOR}`, OUTSIDE]);
    // Few events can be as large as many.
    expect((await read(await using(600_000, {}, {}, 3_000_000_000), "usage-full"))[1]).toBe("Since the month began it has taken in 600,000 events that take up 3,000 MB. At 3,000 MB collecting stops, as a guard against loops and abuse. That is 2 kB for each of 1,500,000 events.");
    // A plan that is full as well is no way out.
    expect((await read(await using(3_000_000, {}), "usage-full")).slice(2)).toEqual([[TURNED, SERVERS, ASK, OUTSIDE], "See your plan (plan)"]);
    // Whoever has not had a launch in the last year hears that one is not cut off, as long as the server has room for it.
    const LAUNCH = " Once a year visits are counted beyond that by themselves, up to 1,000,000 events, so that a good launch is not cut off.", fresh = { self_lifted_at: null }; disk.share = 69;
    expect((await read(await using(82_345, starter, fresh), "usage-80"))[2]).toContain(`Nothing stops when there are more. We keep counting, and there is never a bill for extra use. Only at 300,000 events collecting stops until 1 April 2027.${LAUNCH}`);
    expect((await read(await using(100_345, starter, fresh), "usage-100"))[2]).toContain(`At 300,000 events collecting stops until 1 April 2027. ${GUARD}${LAUNCH}`);
    disk.share = 70; expect((await read(await using(100_345, starter, fresh), "usage-100"))[2]).toContain(`At 300,000 events collecting stops until 1 April 2027. ${GUARD}`);
  });
  it("says that room was made for a launch, how much, and what still stops", async () => {
    const using = async (usage: Record<string, unknown>, plan: Record<string, unknown> = {}) => { const id = await workspaceIn("active", { ...old, self_lifted_at: NOW }, plan); await insert("usage", { workspace_id: id, day: "2027-03-02", ...usage }); return id; };
    const subject = '"Acme" went far beyond its plan, and we go on counting', ONCE = "This happens by itself once a year, so that a good launch is not cut off. It costs nothing extra.";
    expect(await read(await using({ events: 310_000, browser: 309_000 }, { plan: "starter", events: 100_000 }), "usage-launch")).toEqual([subject, "Since the month began it has taken in 310,000 events, and the plan holds 100,000. At 300,000 collecting would have stopped, so we made room: visits are counted up to 1,000,000 events until 1 April 2027.",
      [ONCE, "What your servers send with a key and what is read from your databases still stops at 300,000 events, counted by itself.", "If there are going to be as many every month, choose the plan with 500,000 events. It costs €12 a month, without VAT.", OUTSIDE], "Choose a larger plan (plan)"]);
    // The largest plan that is sold gets ten million, and nobody can buy more by themselves.
    expect(await read(await using({ events: 3_100_000, browser: 3_100_000 }, { plan: "scale", events: 1_000_000 }), "usage-launch")).toEqual([subject, "Since the month began it has taken in 3,100,000 events, and the plan holds 1,000,000. At 3,000,000 collecting would have stopped, so we made room: visits are counted up to 10,000,000 events until 1 April 2027.",
      [ONCE, "What your servers send with a key and what is read from your databases still stops at 3,000,000 events, counted by itself.", "For a larger plan than that, please write to support@example.com.", OUTSIDE], "See your plan (plan)"]);
    expect((await read(await using({ events: 200_000, browser: 200_000, bytes: 620_000_000, browser_bytes: 620_000_000 }, { plan: "starter", events: 100_000 }), "usage-launch"))[1]).toContain("it has taken in 200,000 events that take up 620 MB, and the plan holds 100,000.");
  });
  it("says when only what does not come from browsers is turned away", async () => {
    const using = async (events: number, plan: Record<string, unknown>) => { const id = await workspaceIn("active", { ...old, self_lifted_at: NOW }, plan); await insert("usage", { workspace_id: id, day: "2027-03-02", events, browser: 10 }); return id; };
    const said = (much: string, last: string) => [`Since the month began your servers and databases have filled the room of ${much} events. There we stop to take in what they send, as a guard against loops.`,
      ["What your servers send with a key, and what is read from your databases, is turned away until 1 April 2027. It will be missing from the reports.", "Visits, and everything else that browsers send, are still counted.", last]];
    expect(await read(await using(300_010, { plan: "starter", events: 100_000 }), "usage-servers")).toEqual(['"Acme" takes in nothing more from your servers until 1 April 2027', ...said("300,000", "As soon as you choose the plan with 500,000 events, it goes on. It costs €12 a month, without VAT."), "Choose a larger plan (plan)"]);
    expect(await read(await using(3_000_010, { plan: "scale", events: 1_000_000 }), "usage-servers")).toEqual(['"Acme" takes in nothing more from your servers until 1 April 2027', ...said("3,000,000", "For a larger plan than that, please write to support@example.com."), "See your plan (plan)"]);
  });
  it("says that only the visits of bots are not counted any more", async () => {
    const using = async (bots: number, plan: Record<string, unknown> | null) => { const id = await workspaceIn(plan ? "active" : "trial", { ...old, ...(plan ? {} : { trial_ends_at: after(3) }) }, plan ?? {}); await insert("usage", { workspace_id: id, day: "2027-03-02", events: 10, bots }); await insert("usage", { workspace_id: id, day: "2027-02-28", bots: 5_000_000 }); return id; };
    const MISSING = "What bots fetch until 1 April 2027 will be missing there.";
    expect(await read(await using(100_345, { plan: "starter", events: 100_000 }), "bots-full")).toEqual(['"Acme" counts no more visits of bots until 1 April 2027', "Visits of people and your events are counted as before. Only the page Bots stands still: since the month began bots came 100,345 times, and the plan holds 100,000 of their visits.",
      [MISSING, "As soon as you choose the plan with 500,000 events, their visits are counted again. It costs €12 a month, without VAT."], "Choose a larger plan (plan)"]);
    expect((await read(await using(1_000_345, { plan: "scale", events: 1_000_000 }), "bots-full")).slice(2)).toEqual([[MISSING, "For a larger plan than that, please write to support@example.com."], "See your plan (plan)"]);
  });
  it("says who deleted something, and until when it can be taken back", async () => {
    const until = after(7).toISOString(), points = (...more: string[]) => ["On 12 March 2027 at 14:32 UTC its data is deleted for good.", "If that was a mistake, write to support@example.com before then, and we bring it back.", ...more, "Copies in our backups are gone 35 days after that at the latest, on 16 April 2027."];
    expect(await read(await workspaceIn("closed"), "closing", { by: "sam@example.com", until, plan: "yes" })).toEqual(['The workspace "Acme" was deleted', 'sam@example.com deleted the workspace "Acme" with all of its sites. Nobody can open it any more, and it takes in nothing.', points("Its plan ends with it. Nothing more is charged."), undefined]);
    expect(await read(await workspaceIn("active"), "closing", { site: "Shop", until })).toEqual(['The site "Shop" was deleted', 'We deleted the site "Shop" of the workspace "Acme". Nobody can open it any more, and it takes in nothing.', points(), undefined]);
  });
  it("says why a workspace is suspended, and that it is open again", async () => {
    const held = { ...old, suspended_at: NOW, suspended_for: "Spam." }, SORT = "To sort it out, write to support@example.com.", STILL = "Admins can still download the data on the Data tab, and delete the workspace there.", intro = (why: string) => `Nobody can read its reports for now, and it takes in nothing. The reason: ${why}`, subject = 'The workspace "Acme" is suspended';
    expect(await read(await workspaceIn("active", held, { cancel_at: after(9), period_end: after(9) }), "suspended", { reason: "It sends spam." })).toEqual([subject, intro("It sends spam."),
      [SORT, "Its plan was cancelled and ends on 14 March 2027. Nothing more is charged.", "When its plan is over, its data is kept for 60 days and then deleted. We write to you before that.", STILL], "Download the data (data)"]);
    expect(await read(await workspaceIn("ended", { ...held, ended_at: before(10) }), "suspended")).toEqual([subject, intro("Spam."), [SORT, "Its data is kept until 24 April 2027. Then it is deleted.", STILL], "Download the data (data)"]);
    const open = 'The workspace "Acme" is open again', MISSING = "What your sites and servers sent in the meantime is missing.";
    expect(await read(await workspaceIn("active", old, { cancel_at: after(9), period_end: after(9) }), "resumed")).toEqual([open, "Everybody in it can read its reports again, and it takes in visits and events as before.",
      [MISSING, "Its plan was cancelled and ends on 14 March 2027. To keep it, take that back on the Plan tab before then."], "Keep the plan (plan)"]);
    expect(await read(await workspaceIn("active", old), "resumed")).toEqual([open, "Everybody in it can read its reports again, and it takes in visits and events as before.", [MISSING], "Open the workspace (plan)"]);
    expect(await read(await workspaceIn("ended", { ...old, ended_at: null }), "resumed")).toEqual([open, "It has no plan, so nobody can read its reports until an admin chooses one.", [MISSING, TAKEN("19 March 2027"), ...KEPT("4 May 2027")], "Choose a plan (plan)"]);
  });
  it("certifies that everything is gone", async () => {
    const id = await workspaceIn("closed"), KEPT = "We keep the agreement about handling your data for 10 years, because we have to be able to show it.", GONE = "Copies in our backups are gone 35 days after that at the latest, on 9 April 2027.";
    const expected = (own: string) => ['The workspace "Acme" is deleted', 'On 5 March 2027 at 14:32 UTC we deleted the workspace "Acme" for good, with everything in it: sites, visits, events, accounts, leads, payments and settings.', [GONE, KEPT, own], undefined];
    await tellGone(await row(id), [{ email: "jo@example.com" }], NOW, false); expect(letter(id, "were")).toEqual(expected("Your own account here stays. Once it has been in no workspace for 90 days, it is deleted."));
    await tellGone(await row(id), [{ email: "jo@example.com" }], NOW, true); expect(letter(id, "were")).toEqual(expected("Everybody's own account here is deleted with it, unless they are in another workspace too."));
  });
  it("carries an announcement as it was written", async () => {
    expect((await read(await workspaceIn("active"), "announcement", { text: "New terms from 1 May 2027\n\nThey are shorter." })).slice(0, 2)).toEqual(["New terms from 1 May 2027", "They are shorter."]);
    expect((await read(await workspaceIn("active"), "announcement", { text: " The service is slow tonight. \n" })).slice(0, 2)).toEqual(["News about the service that you use", "The service is slow tonight."]);
  });
  it("leaves out what is not known instead of inventing it", async () => {
    off(); off = hostedOn({ SMTP_URL: box.url, SUPPORT_EMAIL: undefined });
    const id = await workspaceIn("ended", { ...old, ended_at: before(46) }); await join(id); await writeToAdmins(id, "deleting", {}, undefined, NOW); await writeToAdmins(id, "closing", { until: after(7).toISOString() }, undefined, NOW);
    for (const { text } of box.letters) { expect(text).not.toMatch(/undefined|null|backups|write to/); expect(text).toContain("https://stats.example.com/privacy"); }
  });
  it("keeps the marks and line breaks that somebody puts into a name out of the subject and the page", async () => {
    const id = await workspaceIn("ended", { ...old, name: 'A\r\nBcc: sam@example.com <img src=x onerror=1>', ended_at: NOW }); await join(id); await writeToAdmins(id, "ended", {}, undefined, NOW);
    const [{ to, headers, html }] = box.letters; expect(to).toEqual(["jo@example.com"]); expect(headers).not.toHaveProperty("bcc"); expect(headers.subject).toContain('A Bcc: sam@example.com <img src=x onerror=1>'); expect(html).not.toContain("<img");
  });
});

describe("sending", () => {
  it("writes to every admin by a mail of their own, and to nobody else", async () => {
    const id = await workspaceIn("ended"); for (const [email, role] of [["jo@example.com", "admin"], ["sam@example.com", "admin"], ["kim@example.com", "viewer"]] as const) await join(id, email, role);
    await join(await workspaceIn("ended"), "other@example.com");
    expect(await writeToAdmins(id, "ended")).toBe(true); expect(box.letters.map(letter => [letter.to, letter.headers.to])).toEqual([[["jo@example.com"], "jo@example.com"], [["sam@example.com"], "sam@example.com"]]);
  });
  it("goes out once for each period, whoever asks and however many at the same time", async () => {
    const id = await workspaceIn("ended"); await join(id);
    const said = await Promise.all(Array.from({ length: 5 }, () => writeToAdmins(id, "announcement", { text: "Hello" }, "a"))); expect(said.filter(Boolean)).toHaveLength(1);
    expect(await writeToAdmins(id, "announcement", { text: "Hello" }, "a")).toBe(false); expect(box.letters).toHaveLength(1);
    expect(await writeToAdmins(id, "announcement", { text: "Hello" }, "b")).toBe(true); expect(await sql("select kind, period from frondsight.notices order by period")).toEqual([{ kind: "announcement", period: "a" }, { kind: "announcement", period: "b" }]);
    expect(await writeToAdmins(id, "resumed")).toBe(true); expect(await writeToAdmins(id, "resumed")).toBe(true); expect(await count("notices")).toBe(2);
  });
  it("looks once more when it is its turn, because another process may have sent it a moment ago", async () => {
    const id = await workspaceIn("ended"); await join(id); during(/^select 1 from frondsight.notices/, () => writeToAdmins(id, "ended", {}, "x"));
    expect(await writeToAdmins(id, "ended", {}, "x")).toBe(false); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" has ended']);
  });
  it("stays with the process that is writing it, however often others go round and tidy meanwhile", async () => {
    const id = await workspaceIn("ended", { ...old, ended_at: before(2) }); await join(id); during(/^select m.id, m.email from frondsight.workspace_members/, async () => { await care(); await care(); });
    await care(); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" has ended']);
  });
  it("counts as told when one admin got it, so a dead mailbox neither repeats it nor holds anything up", async () => {
    const id = await workspaceIn("ended"); await join(id, "dead@example.com"); await join(id, "jo@example.com"); box.refuse = address => address.startsWith("dead");
    expect(await writeToAdmins(id, "ended", {}, "x")).toBe(true); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" has ended']); expect(await count("notices")).toBe(1);
    expect(await writeToAdmins(id, "ended", {}, "x")).toBe(false); expect(mail()).toEqual([]);
  });
  it("counts as told also when the mail server goes away after the first one", async () => {
    const id = await workspaceIn("ended"); await join(id); await join(id, "sam@example.com"); box.refuse = () => { process.env.SMTP_URL = "smtp://127.0.0.1:1"; return false; };
    expect(await writeToAdmins(id, "ended", {}, "x")).toBe(true); process.env.SMTP_URL = box.url; expect(await writeToAdmins(id, "ended", {}, "x")).toBe(false); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" has ended']);
  });
  it("is not done when nobody took it, and then the operator knows who was not told", async () => {
    const id = await workspaceIn("active"); await join(id); box.refuse = () => true;
    expect(await writeToAdmins(id, "announcement", { text: "Hello" }, "a")).toBe(false); expect([await count("notices"), await count("operator_notes")]).toEqual([0, 0]);
    expect(await writeToAdmins(id, "resumed")).toBe(false);
    expect((await sql("select text from frondsight.operator_notes")).map(note => note.text)).toEqual([`Nobody could be told by mail: The workspace "Acme" is open again. Write to the admins yourself. The command workspace ${id} shows who they are.`]);
    // The log is no place for the addresses of customers, whatever the mail server says.
    expect(JSON.stringify([...vi.mocked(console.error).mock.calls, ...vi.mocked(console.warn).mock.calls])).not.toContain("jo@example.com"); expect(console.error).toHaveBeenCalled();
  });
  it("keeps the addresses that a mail server repeats out of the log", async () => {
    const id = await workspaceIn("active"); await join(id); const server = await strict(/^RCPT/i); expect(await writeToAdmins(id, "announcement", { text: "x" })).toBe(false); server.close();
    const log = vi.mocked(console.error).mock.calls.flat().join(" "); expect(log).toContain("no to RCPT TO:<(an address)>"); expect(log).not.toContain("example.com");
  });
  it("does not try the next admin when there is no mail server at all", async () => {
    process.env.SMTP_URL = "smtp://127.0.0.1:1"; const id = await workspaceIn("active"); for (const name of ["a", "b", "c"]) await join(id, `${name}@example.com`);
    expect(await writeToAdmins(id, "announcement", { text: "Hello" }, "x")).toBe(false); expect(console.error).toHaveBeenCalledTimes(1);
  });
  it("knows no message that it has no words for", async () => {
    const id = await workspaceIn("active"); await join(id);
    for (const kind of ["other", "toString", "constructor"]) await expect(writeToAdmins(id, kind)).rejects.toThrow(`There is no message called "${kind}".`);
    for (const nobody of ["x", "00000000-0000-0000-0000-000000000000", undefined as never]) expect(await writeToAdmins(nobody, "resumed")).toBe(false);
  });
  it("is silent on an install that somebody runs for themselves", async () => {
    const id = await workspaceIn("ended", { ended_at: before(500) }); await join(id); off(); off = hostedOn({ HOSTED: undefined, SMTP_URL: box.url });
    expect(await writeToAdmins(id, "deleting")).toBe(false); await insert("members", { email: "alone@example.com", password_hash: "x", alone_since: before(500) }); await insert("mail_links", { kind: "reset", email: "x", token_hash: "x", expires_at: before(5) });
    const tables = async () => Promise.all(["workspaces", "members", "mail_links", "removed", "leases"].map(table => count(table))), there = await tables();
    await care(); await care(after(1_000)); expect(await tables()).toEqual(there); expect([box.letters, stripe.told]).toEqual([[], []]);
  });
});

describe("a year of one workspace", () => {
  const morning = (day: string) => at(`${day}T09:30:00Z`), MONTHS = "January February March April May June July August September October November December".split(" ");
  /** Every date in a text, as 2027-03-05, or with its time when it has one. */
  const dates = (text: string) => [...text.matchAll(/(\d+) ([A-Z][a-z]+) (\d{4})(?: at (\d\d:\d\d) UTC)?/g)].map(([, day, month, year, time]) => [`${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`, time].filter(Boolean).join(" ")).join(", ");
  interface Trouble { /** The days on which the background work stands still, both included. */ still?: [string, string]; /** The days on which no mail server answers. */ silent?: [string, string] }
  /**
   * Care works at half past nine of every day, which is the very time at which everything here is due, and once a minute before
   * that. Gives back each message with the moment it came at and all the dates in it.
   */
  async function live(from: string, to: string, todo: Record<string, () => unknown> = {}, { still, silent }: Trouble = {}): Promise<string[]> {
    const diary: string[] = [], within = (day: string, days?: [string, string]) => !!days && day >= days[0] && day <= days[1];
    for (let today = morning(from); today <= morning(to); today = after(1, today)) {
      const name = day(today); await todo[name]?.();
      process.env.SMTP_URL = within(name, silent) ? "smtp://127.0.0.1:1" : box.url;
      if (!within(name, still)) for (const now of [new Date(today.getTime() - 60_000), today]) {
        await care(now);
        diary.push(...box.letters.splice(0).map(({ to, headers, text }) => `${now.toISOString().slice(0, 16).replace("T", " ")} | ${to} | ${headers.subject} | ${dates(text)}`));
      }
    }
    return diary;
  }
  /** A workspace that was made on 10 January, with an admin, a viewer who never gets a mail, one site and one event. The one beside it has nothing to be told. */
  async function made() {
    const id = await workspaceIn("trial", { created_at: morning("2027-01-10"), trial_ends_at: morning("2027-01-24") }), other = await workspaceIn("open"); await join(id); await join(id, "kim@example.com", "viewer"); await join(other, "other@example.com");
    for (const [site, workspace_id] of [["s1", id], ["s2", other]]) { await makeSite(site, { workspace_id }); await insert("events", { site_id: site, ts: morning("2027-01-11"), name: "pageview", source: "browser" }); }
    return id;
  }
  /** So many page views. */
  const uses = (id: string, day: string, events: number) => sql("insert into frondsight.usage as u (workspace_id, day, events, browser) values ($1, $2, $3, $3) on conflict (workspace_id, day) do update set events = u.events + excluded.events, browser = u.browser + excluded.browser", [id, day, events]);
  const left = async () => [await count("workspaces"), await count("sites"), await count("events"), await count("members")];
  const ME = "jo@example.com", BOSS = "support@example.com";
  /** What happens to this workspace in the year. */
  const life = (id: string): Record<string, () => unknown> => ({
    "2027-01-23": () => { stripe.plans.set(id, { status: "trialing", period_end: morning("2027-01-24") }); },
    "2027-03-10": () => uses(id, "2027-03-10", 400_000), "2027-03-20": () => uses(id, "2027-03-20", 100_000), "2027-03-25": () => uses(id, "2027-03-25", 1_000_000),
    "2027-04-20": () => { stripe.plans.get(id).broken = true; }, "2027-04-30": () => { Object.assign(stripe.plans.get(id), { status: "active", broken: false, past_due_since: null }); },
    "2027-10-05": () => { const plan = stripe.plans.get(id); plan.cancel_at = plan.period_end; },
  });
  const USUAL = [
    `2027-01-21 09:30 | ${ME} | The trial of "Acme" ends on 24 January 2027 | 2027-01-24, 2027-02-07, 2027-03-25`,
    `2027-03-10 09:29 | ${ME} | "Acme" has used 80% of its events for this month | 2027-04-01`,
    `2027-03-20 09:29 | ${ME} | "Acme" has used up the events of its plan | 2027-04-01`,
    `2027-03-25 09:29 | ${ME} | "Acme" takes in no more visits until 1 April 2027 | 2027-04-01`,
    `2027-04-24 09:30 | ${ME} | A payment for "Acme" did not go through | 2027-05-08 09:30`,
  ];

  it("is told of everything once and on its day, and in the end nothing is left", async () => {
    const id = await made(); let there: number[] = [];
    expect(await live("2027-01-10", "2027-12-31", { ...life(id), "2027-12-23": async () => { there = await left(); } })).toEqual([...USUAL,
      `2027-10-24 09:30 | ${ME} | The plan of "Acme" has ended | 2027-10-24, 2027-11-07, 2027-12-23`,
      `2027-11-07 09:30 | ${ME} | "Acme" takes in no more visits and events | 2027-10-24, 2027-11-07, 2027-12-23`,
      `2027-12-09 09:30 | ${ME} | The data of "Acme" will be deleted on 23 December 2027 | 2027-10-24, 2027-12-23 09:30, 2028-01-27`,
      `2027-12-23 09:30 | ${ME} | The workspace "Acme" is deleted | 2027-12-23 09:30, 2028-01-27`,
    ]);
    expect(there).toEqual([2, 2, 2, 3]); expect(await left()).toEqual([1, 1, 1, 1]);
    const removed = await sql("select kind, at from frondsight.removed order by kind"); expect(removed).toEqual(["member", "member", "site", "workspace"].map(kind => ({ kind, at: morning("2027-12-23") })));
    expect(await count("operator_notes")).toBe(0); expect(stripe.told).toEqual(["checkout", "end"]);
  }, 600_000);
  /** The same workspace from the end of its plan on, which care finds on 24 October. Without trouble it is gone on 23 December. */
  const end = async (to: string, trouble: Trouble, todo = {}) => { const id = await made(); await sql("update frondsight.workspaces set trial_ends_at = $2 where id = $1", [id, morning("2027-02-01")]); stripe.plans.set(id, { status: "active", period_end: morning("2027-10-24"), cancel_at: morning("2027-10-24") }); return { id, diary: await live("2027-10-20", to, todo, trouble) }; };
  const ENDED = `2027-10-24 09:30 | ${ME} | The plan of "Acme" has ended | 2027-10-24, 2027-11-07, 2027-12-23`, STOPPED = `2027-11-07 09:30 | ${ME} | "Acme" takes in no more visits and events | 2027-10-24, 2027-11-07, 2027-12-23`;
  const DELETING = (at: string, date: string, ...dates: string[]) => `${at} | ${ME} | The data of "Acme" will be deleted on ${date} | 2027-10-24, ${dates.join(", ")}`, DELETED = (at: string, gone: string) => `${at} | ${ME} | The workspace "Acme" is deleted | ${at}, ${gone}`, OUTAGE = (at: string, last: string) => `${at} | ${BOSS} | Something needs a look | ${last}`;
  it("gets its full time when care stood still for two weeks and no mail left for one", async () => {
    const { diary } = await end("2028-01-05", { still: ["2027-10-20", "2027-11-02"], silent: ["2027-12-18", "2027-12-24"] });
    expect(diary).toEqual([
      // The plan ended on 24 October. Nobody saw it, so the time begins now.
      `2027-11-03 09:29 | ${ME} | The plan of "Acme" has ended | 2027-11-03, 2027-11-17, 2028-01-02`, `2027-11-17 09:29 | ${ME} | "Acme" takes in no more visits and events | 2027-11-03, 2027-11-17, 2028-01-02`,
      // It was due on 19 December.
      `2027-12-25 09:29 | ${ME} | The data of "Acme" will be deleted on 2 January 2028 | 2027-11-03, 2028-01-02 09:29, 2028-02-06`, OUTAGE("2027-12-25 09:29", "2027-12-24"), DELETED("2028-01-02 09:29", "2028-02-06"),
    ]); expect(await left()).toEqual([1, 1, 1, 1]);
  }, 120_000);
  it("is warned a week ahead, also when care stood still on the day it was to be deleted", async () => {
    const { diary } = await end("2027-12-31", { still: ["2027-12-09", "2027-12-24"] });
    expect(diary).toEqual([ENDED, STOPPED, DELETING("2027-12-25 09:29", "1 January 2028", "2028-01-01 09:29", "2028-02-05")]); expect(await left()).toEqual([2, 2, 2, 3]);
  }, 120_000);
  it("is warned a week ahead, also when no mail left on the day it was to be deleted", async () => {
    const { diary } = await end("2027-12-30", { silent: ["2027-12-09", "2027-12-21"] });
    expect(diary).toEqual([ENDED, STOPPED, DELETING("2027-12-22 09:29", "29 December 2027", "2027-12-29 09:29", "2028-02-02"), OUTAGE("2027-12-22 09:29", "2027-12-21"), DELETED("2027-12-29 09:29", "2028-02-02")]);
  }, 120_000);
  it("hears only the last thing when no mail left for a month", async () => {
    const { diary } = await end("2027-12-24", { silent: ["2027-10-24", "2027-12-10"] });
    expect(diary).toEqual([DELETING("2027-12-11 09:29", "23 December 2027", "2027-12-23 09:30", "2028-01-27"), OUTAGE("2027-12-11 09:29", "2027-12-10"), DELETED("2027-12-23 09:30", "2028-01-27")]);
  }, 120_000);
  it("starts its time anew with every plan", async () => {
    const id = await made(); let deletes: unknown; const pay = (until: string) => () => { stripe.plans.set(id, { status: "active", period_end: morning(until), cancel_at: morning(until) }); };
    const diary = await live("2027-01-20", "2027-05-30", { "2027-03-24": pay("2027-03-27"), "2027-03-25": async () => { deletes = (await row(id)).ended_at; } });
    expect(diary.map(line => line.split(" | ").filter((_, i) => i !== 1 && i !== 3).join(" "))).toEqual([
      '2027-01-21 09:30 The trial of "Acme" ends on 24 January 2027', '2027-01-24 09:30 The trial of "Acme" has ended', '2027-02-07 09:30 "Acme" takes in no more visits and events', '2027-03-11 09:30 The data of "Acme" will be deleted on 25 March 2027',
      // Bought on the last day. Nothing of the first end counts for the second.
      '2027-03-27 09:30 The plan of "Acme" has ended', '2027-04-10 09:30 "Acme" takes in no more visits and events', '2027-05-12 09:30 The data of "Acme" will be deleted on 26 May 2027', '2027-05-26 09:30 The workspace "Acme" is deleted',
    ]); expect(deletes).toBeNull();
  }, 120_000);
});

describe("what is due", () => {
  /** One round, and what one admin got. */
  const hears = async (id: string, now = NOW) => { if (!(await count("workspace_members", `workspace_id = '${id}'`))) await join(id); await care(now); return mail().map(line => line.replace("jo@example.com: ", "")); };
  const free = { ...old, gift_plan: "scale" };
  /** One after the other. A round that finds a workspace without anybody in it tries again an hour later, and would hide a message. */
  const nothing = async (...made: Parameters<typeof workspaceIn>[]) => { for (const one of made) expect(await hears(await workspaceIn(...one))).toEqual([]); };

  it("is nothing for a workspace that runs, that never ends, or that is closed", async () => {
    await nothing(["active", old], ["open"], ["closed", { delete_after: after(6) }], ["trial", { trial_ends_at: after(3.01) }], ["active", { ...free, gift_until: null }], ["active", { ...free, gift_until: after(7.01) }]);
  });
  it("is the end of a free plan, a week before, and not when nothing changes then or something as good runs", async () => {
    // A plan of the same size counts as the paid one, so its end is not the free one's.
    await nothing(["active", { ...free, gift_until: after(3) }, { plan: "scale", events: 1_000_000 }], ["open", { gift_plan: "scale", gift_until: after(3) }], ["active", { ...free, gift_until: after(7.01) }]);
    expect(await hears(await workspaceIn("active", { ...free, gift_until: after(7) }))).toEqual(['The free plan of "Acme" ends on 12 March 2027']);
  });
  it("is an open payment also beside a free plan, but not under a suspension", async () => {
    const owing = { past_due_since: before(3) };
    expect(await hears(await workspaceIn("past_due", { ...free, gift_until: null }, owing))).toEqual(['A payment for "Acme" did not go through']);
    expect(await hears(await workspaceIn("suspended", old, { status: "past_due", ...owing }))).toEqual([]);
  });
  it("is only the date of the deletion for one without a plan from the start, and for a suspended one", async () => {
    for (const [state, extra] of [["new", { created_at: before(60), trial_ends_at: before(60) }], ["suspended", old]] as const) {
      expect(await hears(await workspaceIn(state, { ...extra, ended_at: before(20) }))).toEqual([]); expect(await hears(await workspaceIn(state, { ...extra, ended_at: before(45.99) }))).toEqual([]);
      expect(await hears(await workspaceIn(state, { ...extra, ended_at: before(46) }))).toEqual(['The data of "Acme" will be deleted on 19 March 2027']);
    }
    const id = await workspaceIn("suspended", { ...old, trial_ends_at: after(2) }); await insert("usage", { workspace_id: id, day: "2027-03-02", events: 5_000_000 }); expect(await hears(id)).toEqual([]);
  });
  it("is the highest step of the month, once for each plan", async () => {
    const id = await workspaceIn("active", { ...old, trial_ends_at: before(40) }, { plan: "starter", events: 100_000 }), use = (events: number, bytes = 0) => insert("usage", { workspace_id: id, day: day(before(events % 7 ? 1 : 0)), events, bytes }), periods = async () => (await sql("select kind, period from frondsight.notices order by sent_at, kind")).map(notice => `${notice.kind} ${notice.period}`);
    await use(79_999); expect(await hears(id)).toEqual([]);
    await sql("update frondsight.usage set events = 80000"); expect(await hears(id)).toEqual(['"Acme" has used 80% of its events for this month']); expect(await hears(id, after(1 / 288))).toEqual([]);
    await sql("update frondsight.usage set events = 100000"); expect(await hears(id, after(0.1))).toEqual(['"Acme" has used up the events of its plan']);
    // A larger plan has a month of its own.
    await sql("update frondsight.billing set plan = 'growth', events = 500000"); expect(await hears(id, after(0.2))).toEqual([]);
    await sql("update frondsight.usage set events = 400000"); expect(await hears(id, after(0.3))).toEqual(['"Acme" has used 80% of its events for this month']);
    // Straight to the ceiling, by the room that the events take.
    await sql("update frondsight.usage set events = 450000, bytes = 3000000000"); expect(await hears(id, after(0.4))).toEqual(['"Acme" takes in no more visits until 1 April 2027']);
    expect(await periods()).toEqual(["usage-80 2027-03/100000", "usage-100 2027-03/100000", "usage-80 2027-03/500000", "usage-full 2027-03/1500000"]);
    // Visits of bots have room of their own. A month that is exactly full has lost nothing yet.
    await sql("update frondsight.usage set events = 0, bytes = 0, bots = 500000 where events > 0"); expect(await hears(id, after(0.5))).toEqual([]); await sql("update frondsight.usage set bots = bots + 1 where bots > 0");
    expect(await hears(id, after(0.6))).toEqual(['"Acme" counts no more visits of bots until 1 April 2027']); expect(await hears(id, after(0.7))).toEqual([]);
    // Next month everything begins again.
    expect(await hears(id, after(28))).toEqual([]); await insert("usage", { workspace_id: id, day: "2027-04-01", events: 400_000 }); expect(await hears(id, after(28))).toEqual(['"Acme" has used 80% of its events for this month']);
  });
  it("is that room was made for a launch, and not that anything stopped, once the next page view makes it", async () => {
    disk.share = 10; const id = await workspaceIn("active", { ...old, self_lifted_at: null }, { plan: "starter", events: 100_000 }); await insert("usage", { workspace_id: id, day: "2027-03-02", events: 300_000, browser: 300_000 });
    expect(await hears(id)).toEqual(['"Acme" has used up the events of its plan']);
    await sql("update frondsight.workspaces set self_lifted_at = $1", [NOW]); await sql("update frondsight.usage set events = 300001, browser = 300001"); expect(await hears(id, after(0.1))).toEqual(['"Acme" went far beyond its plan, and we go on counting']); expect(await hears(id, after(0.2))).toEqual([]);
    // What the servers send is measured by itself, and has no part in it.
    await sql("update frondsight.usage set events = 600001"); expect(await hears(id, after(0.3))).toEqual(['"Acme" takes in nothing more from your servers until 1 April 2027']);
    await sql("update frondsight.usage set events = 1000000, browser = 1000000"); expect(await hears(id, after(0.4))).toEqual(['"Acme" takes in no more visits until 1 April 2027']); expect(await hears(id, after(0.5))).toEqual([]);
    // In the month after that everything is as it was before, and the year is not over.
    await insert("usage", { workspace_id: id, day: "2027-04-01", events: 300_000, browser: 300_000 }); expect(await hears(id, after(28))).toEqual(['"Acme" takes in no more visits until 1 May 2027']);
    expect((await sql("select kind, period from frondsight.notices order by sent_at")).map(({ kind, period }) => `${kind} ${period}`)).toEqual(["usage-100 2027-03/100000", "usage-launch 2027-03", "usage-servers 2027-03/300000", "usage-full 2027-03/1000000", "usage-full 2027-04/300000"]);
  });
  it("counts the ceiling of the trial for the month in which the trial ended", async () => {
    const id = await workspaceIn("active", { created_at: before(18), trial_ends_at: before(4) }, { plan: "starter", events: 100_000 }); await insert("usage", { workspace_id: id, day: "2027-03-02", events: 900_000 });
    expect(await hears(id)).toEqual(['"Acme" has used up the events of its plan']); await sql("update frondsight.usage set events = 1000000"); expect(await hears(id)).toEqual(['"Acme" takes in no more visits until 1 April 2027']);
  });
  it("is asked about anew before it is said, because somebody may have bought a plan during the round", async () => {
    const first = await workspaceIn("ended", { ...old, ended_at: before(1) }), second = await workspaceIn("ended", { ...old, ended_at: before(1) }); await join(first, "one@example.com"); await join(second, "two@example.com");
    // Whichever is written to first, the other one buys at that moment.
    during(/^insert into frondsight.notices/, () => sql("insert into frondsight.billing (workspace_id, status, plan, events) select id, 'active', 'growth', 500000 from frondsight.workspaces where id <> all(select workspace_id from frondsight.notices)"));
    await care(); expect(mail()).toHaveLength(1);
  });
  it("is not the end before its day is written down, or it could go out twice", async () => {
    const id = await workspaceIn("active", old); await join(id); during(/order by random/, () => sql("update frondsight.billing set status = 'canceled'")); await care(); expect(mail()).toEqual([]);
    await care(after(1 / 288)); expect(mail()).toEqual(['jo@example.com: The plan of "Acme" has ended']);
  });
  it("waits for longer and longer after a message that nobody took, and goes on with the others", async () => {
    const id = await workspaceIn("ended", { ...old, ended_at: before(1) }), other = await workspaceIn("ended", { ...old, ended_at: before(1) }); await join(id, "dead@example.com"); await join(other);
    const tries: number[] = []; let hour = 0; box.refuse = address => { if (address !== "dead@example.com") return false; tries.push(+hour.toFixed(1)); return true; };
    // An hour, two, four and so on up to a day, each time from the round that tried last.
    for (let round = 0; round < 143; round++) { hour = round * 0.7; await care(after(hour / 24)); }
    expect(tries).toEqual([0, 1.4, 3.5, 7.7, 16.1, 32.2, 56.7, 81.2]); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" has ended']); expect(await count("operator_notes")).toBe(0);
    // Somebody else became an admin. It is not lost.
    await join(id, "sam@example.com"); await care(after(106 / 24)); expect(mail()).toEqual(['sam@example.com: The trial of "Acme" has ended']);
  });
  it("waits with the one message that nobody took, and with no other to the same people", async () => {
    const id = await workspaceIn("trial", { trial_ends_at: after(2) }); await join(id); box.refuse = () => true; await care(); box.refuse = () => false;
    await insert("usage", { workspace_id: id, day: day(NOW), events: 800_000 }); await care(after(1 / 288)); expect(mail()).toEqual(['jo@example.com: "Acme" has used 80% of its events for this month']);
    await care(after(1.1 / 24)); expect(mail()).toEqual(['jo@example.com: The trial of "Acme" ends on 7 March 2027']);
  });
  it("stops as well when the mail server refuses us as the sender, because that is about every message", async () => {
    const server = await strict(/^MAIL/i);
    for (let i = 0; i < 3; i++) await join(await workspaceIn("ended", { ...old, ended_at: before(1) }), `${i}@example.com`); await care(); server.close();
    expect(vi.mocked(console.error).mock.calls.filter(([text]) => String(text).includes("was not sent"))).toHaveLength(1); expect(await sql("select key from frondsight.operator_notes")).toEqual([{ key: "mail to customers" }]);
    process.env.SMTP_URL = box.url; await care(after(1 / 288)); expect(mail().filter(line => line.endsWith("has ended"))).toHaveLength(3);
  });
  it("goes on in the next round when the mail server is so slow that the time is over", async () => {
    for (let i = 0; i < 3; i++) await join(await workspaceIn("ended", { ...old, ended_at: before(1) }), `${i}@example.com`); const pass = slowly(); box.refuse = () => { pass(6); return false; };
    for (const round of [1, 2, 3]) { await care(after(round / 288)); expect(box.letters).toHaveLength(round); } expect(new Set(mail()).size).toBe(3);
  });
  it("stops sending for this round when the mail server is gone, and says so once", async () => {
    for (let i = 0; i < 5; i++) await join(await workspaceIn("ended", { ...old, ended_at: before(1) }), `${i}@example.com`); process.env.SMTP_URL = "smtp://127.0.0.1:1";
    await care(); expect(vi.mocked(console.error).mock.calls.filter(([text]) => String(text).includes("was not sent"))).toHaveLength(1); expect((await sql("select key, text from frondsight.operator_notes"))).toEqual([{ key: "mail to customers", text: "On 5 March 2027 the mail server took no message. Messages to customers wait, and so does every deletion that they have to be told about first. The log says why." }]);
    process.env.SMTP_URL = box.url; await care(after(1 / 288)); expect(box.letters.filter(letter => letter.headers.subject.includes("has ended"))).toHaveLength(5);
  });
});

describe("the end of a workspace", () => {
  it("is written down when it is found, and taken back when somebody pays or gives", async () => {
    const id = await workspaceIn("ended", { ...old, ended_at: null }), fresh = await workspaceIn("new", { created_at: before(1), trial_ends_at: before(1), ended_at: null }), held = await workspaceIn("suspended", { ...old, ended_at: null }), ends = async () => Promise.all([id, fresh, held].map(async one => (await row(one)).ended_at));
    await care(); expect(await ends()).toEqual([NOW, NOW, NOW]); await care(after(1)); expect(await ends()).toEqual([NOW, NOW, NOW]);
    await sql("update frondsight.workspaces set gift_plan = 'growth', gift_until = $1", [after(9)]); await care(after(2)); expect(await ends()).toEqual([null, null, null]);
    // Its next end gets all of its time.
    await care(after(9)); expect(await ends()).toEqual([after(9), after(9), after(9)]);
  });
  it("keeps the moment that another process has just written down", async () => {
    const id = await workspaceIn("ended", { ...old, ended_at: null }); during(/order by random/, () => sql("update frondsight.workspaces set ended_at = $1", [before(1)])); await care(); expect((await row(id)).ended_at).toEqual(before(1));
  });
  it("is not looked for while billing is not set up, or a key that is missing for a day would give everybody a new time", async () => {
    const id = await workspaceIn("ended", { ...old, ended_at: before(59) }), due = await workspaceIn("ended", { ...old, ended_at: before(70) }); await join(id); await join(due); await insert("notices", { workspace_id: due, kind: "deleting", period: day(before(70)), sent_at: before(20) });
    delete process.env.BILLING_STRIPE_KEY; await care(); await care(after(30)); expect([(await row(id)).ended_at, (await row(due)).ended_at]).toEqual([before(59), before(70)]); expect(box.letters).toEqual([]);
  });
  it("comes after fourteen days with an open payment, once Stripe was asked and the plan is over there too", async () => {
    const id = await workspaceIn("past_due", old), since = before(14); await join(id); stripe.plans.set(id, { status: "past_due", past_due_since: since }); await sql("update frondsight.billing set past_due_since = $1", [since]); await insert("notices", { workspace_id: id, kind: "payment-failed", period: day(since) });
    await care(); expect(stripe.told).toEqual([]); expect(mail()).toEqual([]);
    const now = after(1 / 1440); await care(now); expect(stripe.told).toEqual(["refresh", "end"]); expect(mail()).toEqual(['jo@example.com: The plan of "Acme" has ended']); expect(await row(id)).toMatchObject({ status: "canceled", ended_at: now });
  });
  it("does not come when the payment has gone through after all", async () => {
    const id = await workspaceIn("past_due", old, { past_due_since: before(20) }); await join(id); stripe.before = async what => { if (what === "refresh") stripe.plans.set(id, { status: "active", period_end: after(20) }); };
    await care(); expect(stripe.told).toEqual(["refresh"]); expect(mail()).toEqual([]); expect(await row(id)).toMatchObject({ status: "active", ended_at: null });
  });
  it("waits as long as Stripe cannot be reached, and nobody else waits with it", async () => {
    const id = await workspaceIn("past_due", old, { past_due_since: before(20) }), other = await workspaceIn("ended", { ...old, ended_at: null }); await join(id); await join(other, "other@example.com"); stripe.before = async () => { throw new Error("Stripe does not answer right now."); };
    await care(); expect(mail()).toEqual(['other@example.com: The trial of "Acme" has ended']); expect([(await row(id)).ended_at, (await row(other)).ended_at]).toEqual([null, NOW]);
    stripe.plans.set(id, { status: "past_due", past_due_since: before(20) }); stripe.before = async () => {}; await care(after(1 / 288)); expect(mail()).toEqual(['jo@example.com: The plan of "Acme" has ended']);
  });
  it("comes for everybody, also when one of them takes all the time there is in every round", async () => {
    const [slow, late] = [await workspaceIn("past_due", old, { past_due_since: before(20) }), await workspaceIn("past_due", old, { past_due_since: before(20) })].sort(), others = []; for (let i = 0; i < 5; i++) others.push(await workspaceIn("ended", { ...old, ended_at: null }));
    const pass = slowly(); stripe.plans.set(late, { status: "past_due", past_due_since: before(20) }); stripe.before = async (_, id) => { if (id !== slow) return; pass(4); throw new Error("Stripe does not answer right now."); };
    // Whoever needs nothing from Stripe is looked at first, and the others in another order every time.
    await care(); for (const id of others) expect((await row(id)).ended_at).toEqual(NOW);
    for (let round = 1; !(await row(late)).ended_at; round++) { expect(round).toBeLessThan(50); await care(after(round / 288)); } expect((await row(slow)).ended_at).toBeNull();
  });
  it("waits when Stripe knows nothing of the plan, because it may still ask for money somewhere", async () => {
    // Billing has told the operator then, and leaves the plan as it is.
    const id = await workspaceIn("past_due", old, { past_due_since: before(20) }); await join(id); await care(); expect(stripe.told).toEqual(["refresh", "end"]); expect(mail()).toEqual([]); expect(await row(id)).toMatchObject({ status: "past_due", ended_at: null });
  });
  it("comes for a plan with an open payment also beside a free one, and locks nobody out", async () => {
    const id = await workspaceIn("past_due", { ...old, gift_plan: "scale", gift_until: null }, { past_due_since: before(15) }); await join(id); stripe.plans.set(id, { status: "past_due", past_due_since: before(15) });
    await care(); expect(stripe.told).toEqual(["refresh", "end"]); expect(await row(id)).toMatchObject({ status: "canceled", ended_at: null }); expect(mail()).toEqual([]);
  });
});

describe("a workspace with which something goes wrong", () => {
  /** Whichever is first, because they have another order in every round. */
  const unlucky = () => { let first = ""; return (id: string) => { if ((first ||= id) === id) throw new Error("Something is wrong with this one."); }; };
  it("keeps no other from its end", async () => {
    const look = unlucky(); for (let i = 0; i < 3; i++) stripe.plans.set(await workspaceIn("past_due", old, { past_due_since: before(20) }), { status: "past_due", past_due_since: before(20) });
    stripe.before = async (what, id) => { if (what !== "repair") look(id); }; await care(); expect(await count("workspaces", "ended_at is not null")).toBe(2);
  });
  it("keeps no other from its message", async () => {
    const look = unlucky(), real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>; for (let i = 0; i < 3; i++) await join(await workspaceIn("trial", { trial_ends_at: after(2) }), `person-${i}@example.com`);
    vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (String(args[0]).endsWith("where w.id = $1 and w.closed_at is null")) look((args[1] as string[])[0]); return real(...args); }) as never); await care(); expect(mail()).toHaveLength(2);
  });
  it("keeps no other from its message, also when only its own address is refused", async () => {
    let dead = ""; box.refuse = address => (dead ||= address) === address; for (let i = 0; i < 3; i++) await join(await workspaceIn("trial", { trial_ends_at: after(2) }), `person-${i}@example.com`);
    await care(); expect(mail()).toHaveLength(2);
  });
  it("keeps no other from being closed when its time is over", async () => {
    const look = unlucky(); for (let i = 0; i < 3; i++) await insert("notices", { workspace_id: await workspaceIn("ended", { ...old, ended_at: before(60) }), kind: "deleting", period: day(before(60)), sent_at: before(14) });
    stripe.before = async (what, id) => { if (what === "checkout") look(id); }; await care(); expect(await sql("select closed_at from frondsight.workspaces")).toEqual([{ closed_at: null }]);
  });
});

describe("closing by a person", () => {
  const closed = (id: string) => sql("select closed_at, delete_after from frondsight.workspaces where id = $1", [id]).then(([row]) => row);
  it("ends an open checkout, cancels the plan, closes, and tells every admin who it was", async () => {
    const id = await workspaceIn("active", old); await join(id); await join(id, "sam@example.com"); stripe.plans.set(id, { status: "active", period_end: after(9) }); const began = Date.now();
    await closeWorkspace(id, "jo@example.com");
    expect(stripe.told).toEqual(["checkout", "cancel"]); const { closed_at, delete_after } = await closed(id); expect(delete_after - closed_at).toBe(7 * DAY); expect(Math.abs(closed_at - began)).toBeLessThan(20_000);
    expect(box.letters.map(letter => letter.to[0])).toEqual(["jo@example.com", "sam@example.com"]);
    expect(box.letters[0].text).toContain('jo@example.com deleted the workspace "Acme" with all of its sites.'); expect(box.letters[0].text).toContain("Its plan ends with it. Nothing more is charged."); expect(box.letters[0].text).toContain(delete_after.toISOString().slice(11, 16));
  });
  it("ends a plan with an open payment at once, because nothing of it is paid", async () => {
    const id = await workspaceIn("past_due", old); stripe.plans.set(id, { status: "past_due", past_due_since: before(3) }); await closeWorkspace(id); expect(stripe.told).toEqual(["checkout", "cancel", "end"]); expect((await row(id)).status).toBe("canceled");
  });
  it("says nothing of a plan that there never was", async () => { const id = await workspaceIn("trial"); await join(id); await closeWorkspace(id); expect(box.letters[0].text).toContain('We deleted the workspace "Acme"'); expect(box.letters[0].text).not.toContain("Its plan"); });
  it("closes every site at once, stops what is read for each of them, and opens all of them again", async () => {
    const id = await workspaceIn("ended"), sites = ["s1", "s2", "s3"], there = async () => (await Promise.all(sites.map(site => siteById(site)))).filter(Boolean).length, reads = () => sql("select s.version, c.connected_at from frondsight.sources s join frondsight.stripe_connections c using (site_id) order by site_id");
    for (const site of sites) { await makeSite(site, { workspace_id: id }); await insert("sources", { site_id: site, name: "x", url_env: "SOURCE_X_URL", mapping: "{}" }); await insert("stripe_connections", { site_id: site, key_enc: "x", key_end: "x", heard_at: NOW }); }
    const before = await reads(); expect(await there()).toBe(3); await closeWorkspace(id); expect(await there()).toBe(0);
    expect((await reads()).map((read, i) => [read.version - before[i].version, read.connected_at > before[i].connected_at])).toEqual(sites.map(() => [1, true]));
    await reopenWorkspace(id); expect(await there()).toBe(3);
  });
  it("closes nothing while Stripe cannot be reached, whichever step it is, and can then be done again", async () => {
    for (const step of ["checkout", "cancel", "end"]) {
      const id = await workspaceIn("past_due", old); stripe.plans.set(id, { status: "past_due", past_due_since: before(3) }); stripe.before = async what => { if (what === step) throw new Error("Stripe does not answer right now. Try again in a few minutes."); };
      await expect(closeWorkspace(id)).rejects.toThrow("Stripe does not answer right now."); expect((await closed(id)).closed_at).toBeNull(); stripe.before = async () => {}; await closeWorkspace(id); expect((await closed(id)).closed_at).toBeInstanceOf(Date);
    }
  });
  it("happens once when two people do it at the same moment", async () => {
    const id = await workspaceIn("active", old); await join(id); const done = await Promise.allSettled([closeWorkspace(id, "jo@example.com"), closeWorkspace(id, "sam@example.com"), closeWorkspace(id)]);
    expect(done.filter(({ status }) => status === "fulfilled")).toHaveLength(1); expect(box.letters).toHaveLength(1);
    for (const one of done) if (one.status === "rejected") expect(one.reason.message).toMatch(/^(This workspace no longer exists\.|The plan of this workspace is being changed right now\. Wait a moment, then try again\.)$/);
  });
  it("does not close beside somebody who changes the plan, or whose checkout has just begun", async () => {
    const id = await workspaceIn("trial"); await withLease(`billing:${id}`, () => expect(closeWorkspace(id)).rejects.toThrow("The plan of this workspace is being changed right now. Wait a moment, then try again.")); expect((await closed(id)).closed_at).toBeNull();
    stripe.before = async what => { if (what === "cancel") during(/w.closed_at is null$/, () => sql("insert into frondsight.billing (workspace_id, checkout_id) values ($1, 'cs_new')", [id])); }; await expect(closeWorkspace(id)).rejects.toThrow(/being changed right now/); expect((await closed(id)).closed_at).toBeNull();
    vi.mocked(pool().query).mockRestore(); stripe.before = async () => {}; await closeWorkspace(id); expect((await closed(id)).closed_at).toBeInstanceOf(Date);
  });
  it("can be taken back until a minute before its day, because the clocks of two machines are never quite the same", async () => {
    const id = await workspaceIn("ended"); await makeSite("s1", { workspace_id: id }); await closeSite("s1"); await closeWorkspace(id); const until = async (left: string) => { for (const table of ["sites", "workspaces"]) await sql(`update frondsight.${table} set delete_after = now() + $1::interval`, [left]); };
    await until("59 seconds"); await expect(reopenSite("s1")).rejects.toThrow(/that can still be opened/); await expect(reopenWorkspace(id)).rejects.toThrow(/that can still be opened/);
    await until("1 hour"); await reopenSite("s1"); await reopenWorkspace(id); expect(await count("workspaces", "closed_at is null")).toBe(1); expect(await count("sites", "closed_at is null")).toBe(1);
  });
  it("is done although nobody can be told, and the operator learns who does not know", async () => {
    const id = await workspaceIn("active", old); await join(id); await makeSite("s1", { workspace_id: id, name: "Shop" }); box.refuse = () => true;
    await closeSite("s1", "jo@example.com"); await closeWorkspace(id); expect((await closed(id)).closed_at).toBeInstanceOf(Date); expect(await count("operator_notes")).toBe(1);
    expect((await sql("select text from frondsight.operator_notes"))[0].text).toContain('Nobody could be told by mail: The workspace "Acme" was deleted.');
  });
  it("tells every admin of a site that somebody deleted", async () => {
    const id = await workspaceIn("active", old); await join(id); await join(id, "kim@example.com", "viewer"); await makeSite("s1", { workspace_id: id, name: "Shop" }); await closeSite("s1", "jo@example.com");
    expect(mail()).toEqual(['jo@example.com: The site "Shop" was deleted']); expect(stripe.told).toEqual([]);
  });
});

/** Every table, with one row in it for a customer: the names of the columns and what stands there. Whoever adds a table adds it here, or in `OTHERS` when it holds nothing of anybody. */
const FILLED: Record<string, (ids: { workspace: string; member: string; site: string; uuid: string; n: string }) => Record<string, unknown> | undefined> = {
  workspaces: () => undefined, sites: () => undefined, members: () => undefined, workspace_members: () => undefined, removed: () => undefined,
  billing: ({ workspace }) => ({ workspace_id: workspace, customer_id: `cus-${workspace}` }), notices: ({ workspace }) => ({ workspace_id: workspace, kind: "ended", period: "x" }), usage: ({ workspace }) => ({ workspace_id: workspace, day: "2027-03-01", events: 3 }),
  invitations: ({ workspace, member, uuid, n }) => ({ workspace_id: workspace, email: `guest-${n}@example.com`, role: "viewer", token_hash: uuid, invited_by: member, expires_at: after(3_000) }), agreements: ({ workspace }) => ({ workspace_id: workspace, company: "Acme", country: "Sweden", accepted_by: "Jo", terms: "x", dpa: "x" }),
  mail_links: ({ member, uuid, n }) => ({ kind: "reset", email: `person-${n}@example.com`, member_id: member, token_hash: uuid, expires_at: after(3_000) }), operator_notes: ({ uuid }) => ({ key: `other ${uuid}`, text: "x", sent_at: NOW }),
  accounts: ({ site }) => ({ site_id: site, id: "a1" }), users: ({ site }) => ({ site_id: site, id: "u1", account_id: "a1" }), sessions: ({ site, uuid }) => ({ id: uuid, site_id: site, visitor_id: "v", started_at: NOW, last_at: NOW }),
  events: ({ site, uuid }) => ({ site_id: site, ts: NOW, name: "pageview", source: "browser", session_id: uuid }), leads: ({ site, uuid }) => ({ site_id: site, id: "l1", source: "browser", at: NOW, kind: "Demo", kind_key: "demo", session_id: uuid }),
  subscriptions: ({ site }) => ({ site_id: site, id: "sub1", source: "stripe", account_id: "a1", status: "active", currency: "EUR", monthly: 5, started_at: NOW }), subscription_changes: ({ site }) => ({ site_id: site, subscription_id: "sub1", at: NOW, monthly: 5, how: "start" }),
  stripe_customers: ({ site }) => ({ site_id: site, customer_id: "cus_9", account_id: "a1" }), stripe_connections: ({ site }) => ({ site_id: site, key_enc: "x", key_end: "x", heard_at: NOW }), sources: ({ site, uuid }) => ({ id: uuid, site_id: site, name: "x", url_env: "SOURCE_X_URL", mapping: "{}" }),
  source_cursors: ({ uuid }) => ({ source_id: uuid, stream: "x" }), former_sources: ({ site, uuid }) => ({ id: uuid, site_id: site, place_hash: "x", mapping: "{}" }), api_keys: ({ site, member }) => ({ site_id: site, name: "x", kind: "read", prefix: "x", hash: site, created_by: member }),
  oauth_grants: ({ site, member, workspace }) => ({ client_id: "c1", member_id: member, site_id: site, workspace_id: workspace }), funnels: ({ site }) => ({ site_id: site, name: "x", steps: "[]" }), alert_rules: ({ site, uuid }) => ({ id: uuid, site_id: site, name: "x", kind: "quiet", config: "{}" }),
  alert_firings: ({ site, uuid }) => ({ rule_id: uuid, site_id: site, account_id: "a1", dedupe: "x", since: NOW }), channel_rules: ({ site }) => ({ site_id: site, field: "utm_source", op: "is", value: "x", channel: "x" }), links: ({ site }) => ({ site_id: site, name: "x", url: "https://example.com", utm_source: "x" }),
  campaigns: ({ site }) => ({ site_id: site, id: "1", name: "x" }), spend: ({ site }) => ({ site_id: site, first_day: "2027-03-01", last_day: "2027-03-02", channel: "x", auto_channel: "x", amount: 5 }), signals: ({ site }) => ({ site_id: site, kind: "x" }), erased: ({ site }) => ({ site_id: site, kind: "account", hash: site }),
  skipped: ({ site }) => ({ site_id: site, day: "2027-03-01", why: "page" }), seen_hosts: ({ site }) => ({ site_id: site, host: "x", first_day: "2027-03-01" }), note_sources: ({ site, member, uuid }) => ({ id: uuid, site_id: site, kind: "github", created_by: member }),
  notes: ({ site, member, uuid }) => ({ site_id: site, day: "2027-03-01", body: "x", source_id: uuid, made_by: "person", member_id: member }), crawls: ({ site }) => ({ site_id: site, hour: NOW, bot: "x", proof: "name", path: "/" }), crawl_ids: ({ site }) => ({ site_id: site, id: "x" }),
  site_names: ({ site, member }) => ({ site_id: site, name: "stats.example.com", created_by: member }), imports: ({ site, member }) => ({ site_id: site, source: "csv", first_day: "2027-03-01", last_day: "2027-03-02", created_by: member }), imported: () => undefined,
  payment_connections: ({ site, member, uuid }) => ({ id: uuid, site_id: site, provider: "polar", created_by: member }), outside: ({ site, member }) => ({ site_id: site, service: "meta_ads", kind: "key", secret_enc: "x", created_by: member }), outside_answers: ({ site }) => ({ site_id: site, service: "meta_ads", question: "x", answer: "{}" }),
  event_names: ({ site }) => ({ site_id: site, name: "x" }), segments: ({ site, member }) => ({ site_id: site, name: "x", filters: "{}", created_by: member }), shares: ({ site, member, uuid }) => ({ id: uuid, site_id: site, name: "x", shows: ["web"], created_by: member }),
  sent: ({ site, uuid }) => ({ site_id: site, rule_id: uuid, kind: "event", key: "x", place: "slack", account_id: "a1" }), alert_queue: ({ site }) => ({ site_id: site, event_id: 1 }), hooks: ({ site, member, uuid }) => ({ id: uuid, site_id: site, name: "x", url_enc: "x", secret_enc: "x", created_by: member }),
  mail_stops: ({ site }) => ({ site_id: site, kind: "weekly", address_hash: "x" }), push_devices: ({ member, uuid }) => ({ id: uuid, member_id: member, endpoint_hash: uuid, address_enc: "x", name: "x" }), member_logins: ({ member, uuid }) => ({ provider: "google", subject: uuid, member_id: member }),
  mornings: ({ member, site }) => ({ member_id: member, hour: 8, timezone: "Europe/Stockholm", sites: [site], way: "mail", next_at: NOW }),
  changes: ({ workspace, site }) => ({ workspace_id: workspace, site_id: site, by_kind: "key", by_name: "x", what: "x" }), chores: ({ site }) => ({ id: "x", site_id: site }), usage_sites: ({ site }) => ({ site_id: site, day: "2027-03-01", kinds: "{}", names: "{}" }),
  checkouts: ({ site }) => ({ site_id: site, key: "x", visit: "x", customer_id: "cus_1" }),
  site_icons: ({ site }) => ({ site_id: site, host: "example.com" }),
};
/** Nothing of a customer: what ran, what is running, today's salt, apps that people connect, and who had a trial already, as a hash. Rates of exchange, and sign-ins on another machine that wait for some minutes. */
const OTHERS = ["migrations", "leases", "daily_salts", "oauth_clients", "trials", "rates", "oauth_devices"];
/** A table of a site that stays small, because there is a limit to how many somebody can make. It goes in one piece. */
const SMALL = ["sources", "former_sources", "api_keys", "funnels", "alert_rules", "channel_rules", "links", "stripe_connections", "oauth_grants", "signals",
  "skipped", "note_sources", "site_names", "imports", "payment_connections", "outside", "event_names", "segments", "shares", "hooks", "mail_stops", "changes", "chores", "usage_sites", "site_icons"];

describe("deleting", () => {
  /** A workspace with two sites and a row in every table, whose end came sixty days ago and whose admin was told in time. `n` makes ids that nothing else has. */
  let made = 0;
  async function full(extra: Record<string, unknown> = {}, names = ["a", "b"]) {
    const n = String(++made).padStart(4, "0"), workspace = await workspaceIn("ended", { ...old, name: `Name-${n}`, ended_at: before(60), ...extra }), member = await join(workspace, `person-${n}@example.com`), sites = names.map(name => `site-${n}-${name}`);
    await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ('c1', 'x', '{}') on conflict do nothing");
    for (const [i, site] of sites.entries()) {
      await makeSite(site, { workspace_id: workspace }); const ids = { workspace, member, site, n, uuid: `${n}000${i}-0000-4000-8000-000000000000` };
      for (const [table, fill] of Object.entries(FILLED)) { const values = fill(ids); if (values && !(i && ["billing", "notices", "usage", "agreements", "invitations", "mornings"].includes(table))) await insert(table, values); }
      await sql("insert into frondsight.imported (import_id, site_id, day, kind) select id, site_id, first_day, 'all' from frondsight.imports where site_id = $1", [site]);
    }
    await insert("notices", { workspace_id: workspace, kind: "deleting", period: day(before(60)), sent_at: before(14) }); box.letters.length = 0;
    return { workspace, member, sites, ids: [workspace, member, ...sites, `person-${n}`, `Name-${n}`, `guest-${n}`] };
  }
  const tables = async () => (await sql<{ name: string }>("select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'frondsight' and c.relkind in ('r', 'p') order by 1")).map(table => table.name);
  /** Where anything of these is found, in any column of any table, apart from the two places that are meant to remember. */
  const traces = async (ids: string[]) => (await sql((await tables()).filter(table => !["removed", "agreements"].includes(table)).map(table => `select '${table}' as name where exists (select 1 from frondsight.${table} x where x::text ~ '${ids.join("|")}')`).join(" union all ") + " order by 1")).map(row => row.name);
  /** Everything there is, to see that nothing of somebody else changed. */
  const all = async (ids: string[]) => { const rows: Record<string, unknown> = {}; for (const table of await tables()) rows[table] = (await sql(`select x::text from frondsight.${table} x where x::text ~ '${ids.join("|")}' order by 1`)).map(row => row.x); return rows; };

  it("knows every table that there is", async () => {
    expect([...Object.keys(FILLED), ...OTHERS].sort()).toEqual(await tables());
    // Every table that hangs on a site goes in steps, or is known to stay small.
    const under = (await sql("select distinct c.conrelid::regclass::text as name from pg_constraint c where c.contype = 'f' and c.confrelid = 'frondsight.sites'::regclass")).map(row => row.name.replace("frondsight.", "").replaceAll('"', ""));
    expect([...LONG.map(([table]) => table), ...SMALL].sort()).toEqual([...under, "subscription_changes", "imported"].filter((name, i, names) => names.indexOf(name) === i).sort());
    // Each step has to find its rows without reading the whole table.
    for (const [table, key] of LONG) expect(await sql("select 1 from pg_index i where i.indrelid = $1::regclass and i.indpred is null and (select array_agg(a.attname::text order by k.n) from unnest(i.indkey::int[]) with ordinality k (attnum, n) join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where k.n <= 2) = array['site_id', $2]", [`frondsight.${table}`, key]), `${table} by ${key}`).not.toHaveLength(0);
  });
  it("leaves nothing of a workspace whose time is over, and touches nobody else", async () => {
    const mine = await full(), other = await full({ ended_at: before(20) }), there = await all(other.ids); for (const table of Object.keys(FILLED)) expect(await count(table) + (table === "removed" ? 1 : 0), table).toBeGreaterThan(0);
    // Somebody who is in another workspace too stays, and so does the note about this one's agreement.
    const kim = await join(mine.workspace, "kim@example.com"); await join(other.workspace, "kim@example.com", "viewer");
    await care();
    expect(await traces(mine.ids)).toEqual([]); expect(await count("members", `id = '${kim}'`)).toBe(1); expect(box.letters.filter(letter => letter.headers.subject.endsWith("is deleted")).map(letter => letter.to[0]).sort()).toEqual(["kim@example.com", `${mine.ids[4]}@example.com`]);
    expect(await sql("select kind, id, at from frondsight.removed order by kind, id")).toEqual([{ kind: "member", id: mine.member, at: NOW }, ...mine.sites.map(id => ({ kind: "site", id, at: NOW })), { kind: "workspace", id: mine.workspace, at: NOW }]);
    expect(await sql("select workspace_deleted_at from frondsight.agreements where workspace_id = $1", [mine.workspace])).toEqual([{ workspace_deleted_at: NOW }]);
    const { workspace_members: members, ...rest } = await all(other.ids), { workspace_members: before_, ...then } = there; expect(rest).toEqual({ ...then, notices: rest.notices }); expect(members).toHaveLength((before_ as string[]).length + 1);
  });
  it("leaves the people when a person deleted the workspace, and everything until its day has come", async () => {
    const mine = await full({ ended_at: before(3) }), there = await all(mine.ids); await closeWorkspace(mine.workspace); box.letters.length = 0; const closed = (await sql("select closed_at from frondsight.workspaces"))[0].closed_at as Date;
    await care(after(6.99, closed)); const { workspaces, sources, stripe_connections, payment_connections, ...rest } = await all(mine.ids), { workspaces: a, sources: b, stripe_connections: c, payment_connections: d, ...then } = there; expect(rest).toEqual(then); expect([workspaces, sources, stripe_connections, payment_connections]).not.toEqual([a, b, c, d]); expect(box.letters).toEqual([]);
    await care(after(7, closed)); expect(await traces([mine.workspace, ...mine.sites])).toEqual([]); expect(await sql("select id, alone_since from frondsight.members")).toEqual([{ id: mine.member, alone_since: after(7, closed) }]);
    expect(box.letters[0].text).toContain("Your own account here stays. Once it has been in no workspace for 90 days, it is deleted.");
  });
  it("deletes a site of a workspace that goes on, with nothing left of it", async () => {
    const { workspace, sites: [gone, stays], member } = await full({ ended_at: before(3) }), there = await all([stays]); await closeSite(gone); await removeClosed(inDays(7.01));
    expect(await traces([gone])).toEqual([]); expect(await all([stays])).toEqual(there); expect(await sql("select kind, id from frondsight.removed")).toEqual([{ kind: "site", id: gone }]); expect(await count("workspaces", `id = '${workspace}'`)).toBe(1); expect(await count("members", `id = '${member}'`)).toBe(1);
  });
  it.each(["a site", "a workspace"])("of %s goes in steps, stops when its time is over, and goes on from there", async what => {
    const id = await workspaceIn("active", old); await makeSite("s1", { workspace_id: id }); await makeSite("s2", { workspace_id: id });
    // Many at the same moment, and more than one step of them.
    for (const [site, n] of [["s1", 12_345], ["s2", 50]] as const) await sql("insert into frondsight.events (site_id, ts, name, source) select $1, $2::timestamptz + (n % 3) * interval '1 day', 'pageview', 'browser' from generate_series(1, $3::int) n", [site, before(9), n]);
    await sql("insert into frondsight.accounts (site_id, id) select 's1', 'a' || n from generate_series(1, 5000) n"); await (what === "a site" ? closeSite("s1") : closeWorkspace(id));
    // A clock that is over after the second step.
    let deletes = 0; const real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>, clock = vi.spyOn(Date, "now"), asked = vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { const answer = await real(...args); if (String(args[0]).includes("delete from")) { if (++deletes === 2) clock.mockReturnValue(8e15); } return answer; }) as never);
    await removeClosed(inDays(8), 60_000); expect(deletes).toBe(2); expect(await count("events", "site_id = 's1'")).toBe(2_345); expect(await count("sites")).toBe(2); expect(await count("removed")).toBe(0);
    clock.mockRestore(); asked.mockRestore(); await removeClosed(inDays(8), 60_000); expect([await count("events"), await count("accounts"), await count("sites"), await count("workspaces"), await count("removed")]).toEqual(what === "a site" ? [50, 0, 1, 1, 1] : [0, 0, 0, 0, 3]);
  });
  it("goes on with the others when one cannot go, and leaves that one closed with its date, so a command can say so", async () => {
    const { sites: [bad, fine] } = await full({ ended_at: before(3) }), real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>; await closeSite(bad); await closeSite(fine);
    vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (String(args[0]).includes("delete from") && (args[1] as unknown[])[0] === bad) throw new Error("canceling statement due to lock timeout"); return real(...args); }) as never);
    await removeClosed(inDays(7.01)); expect(await sql("select id, delete_after from frondsight.sites")).toEqual([{ id: bad, delete_after: expect.any(Date) }]); expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain("canceling statement due to lock timeout");
  });
  it("does nothing before Stripe has ended the plan, and goes on with the others", async () => {
    // They go by their ids, so the one that cannot go is the first of the two.
    const [stuck, fine] = [await full(), await full()].sort((a, b) => (a.workspace < b.workspace ? -1 : 1)); stripe.before = async (what, id) => { if (what === "end" && id === stuck.workspace) throw new Error("Stripe does not answer right now."); }; const there = await all(stuck.sites);
    await care(); expect(await traces(fine.ids)).toEqual([]); expect(await all(stuck.sites)).toEqual({ ...there, sites: expect.anything(), sources: expect.anything(), stripe_connections: expect.anything(), payment_connections: expect.anything() }); expect(await count("events")).toBe(2);
    expect(await count("workspaces", `id = '${stuck.workspace}' and delete_after <= '${NOW.toISOString()}'`)).toBe(1);
    // After a day somebody has to look.
    expect(await count("operator_notes", "key like 'undeleted%'")).toBe(0); await care(after(1)); expect((await sql("select text from frondsight.operator_notes where key like 'undeleted%'")).map(note => note.text)).toEqual([`The workspace ${stuck.workspace} should have been deleted on 2027-03-05, and that does not work. The log says why.`]);
    stripe.before = async () => {}; await care(after(2)); expect(await traces(stuck.ids)).toEqual(["operator_notes"]); expect(await count("operator_notes", `text ~ '${stuck.ids.slice(2).join("|")}'`)).toBe(0);
  });
  it("can be cut off at any statement, and the next round does the rest", async () => {
    const other = await full({ ended_at: before(3) }), there = await all(other.ids); let died = 0;
    for (let n = 1; ; n++) {
      const mine = await full({}, ["a"]), dead = await dying(n, () => care()); box.letters.length = 0;
      if (dead) died++; else break;
      // Nothing is half there: as long as the workspace is, somebody can still sign in, and nobody was told that it is gone.
      if (await count("workspaces", `id = '${mine.workspace}'`)) expect(await count("workspace_members", `workspace_id = '${mine.workspace}'`)).toBe(1);
      // What the dead process had claimed runs out within ninety seconds, and is tidied away a day after that.
      await sql("update frondsight.leases set until = now() - interval '2 days' where holder <> 'care'"); await care(after(5 / 1440));
      expect((await traces(mine.ids)).filter(table => table !== "operator_notes"), `after statement ${n}`).toEqual([]); expect((await sql("select kind from frondsight.removed where id = any($1) order by kind", [mine.ids])).map(row => row.kind), `after statement ${n}`).toEqual(["member", "site", "workspace"]);
    }
    expect(died).toBeGreaterThan(30); const { notices, ...rest } = await all(other.ids), { notices: before_, ...then } = there; expect(rest).toEqual(then); expect(notices).toHaveLength((before_ as string[]).length + 1);
  }, 180_000);
  it("is not silent when the process dies between the last row and the last message", async () => {
    const mine = await full(); let dead = false; const real = pg.Client.prototype.query as (...args: unknown[]) => unknown, spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) { if (dead) throw new Error("This process is gone."); return real.apply(this, args); } as never);
    box.refuse = () => (dead = true); await care(); spy.mockRestore(); box.refuse = () => false; expect(await count("workspaces")).toBe(0);
    // A moment later that message may still be on its way, from another process.
    await care(after(9 / 1440)); expect(mail()).toEqual([]);
    await care(after(11 / 1440)); expect(mail()).toEqual(["support@example.com: Something needs a look"]); expect((await sql("select text from frondsight.operator_notes where key like 'untold%'"))[0].text).toBe(`"${mine.ids[5]}" (${mine.workspace}) was deleted, and nobody knows whether its admins were told. Write to them yourself: ${mine.ids[4]}@example.com.`);
  });
  it("does no harm when several processes do it at the same time", async () => {
    for (let i = 0; i < 5; i++) {
      const mine = await full(), late = await workspaceIn("ended", { ...old, ended_at: before(2) }); await join(late, `late-${i}@example.com`); await sql("insert into frondsight.events (site_id, ts, name, source) select $1, $2::timestamptz + n * interval '1 second', 'pageview', 'browser' from generate_series(1, 11000) n", [mine.sites[0], before(9)]);
      await Promise.all(Array.from({ length: 4 }, () => care())); await care(after(i / 288));
      expect(await traces(mine.ids)).toEqual([]); expect(mail().sort()).toEqual([`late-${i}@example.com: The trial of "Acme" has ended`, `${mine.ids[4]}@example.com: The workspace "${mine.ids[5]}" is deleted`].sort()); await sql("delete from frondsight.workspaces");
    }
    expect(vi.mocked(console.error).mock.calls).toEqual([]);
  }, 60_000);

  describe("at the last moment", () => {
    const closed = async (id: string) => !(await count("workspaces", `id = '${id}' and closed_at is null`));
    it("asks Stripe once more, and stops when somebody has paid", async () => {
      const { workspace, sites } = await full(); stripe.before = async what => { if (what === "checkout") stripe.plans.set(workspace, { status: "active", period_end: after(30) }); };
      await care(); expect(stripe.told).toEqual(["checkout"]); expect(await closed(workspace)).toBe(false); expect(await row(workspace)).toMatchObject({ status: "active", ended_at: null }); expect(await count("events", `site_id = '${sites[0]}'`)).toBe(1); await care(after(20)); expect(await closed(workspace)).toBe(false);
    });
    it("closes nothing without billing, whoever asks", async () => {
      const { workspace } = await full(), key = process.env.BILLING_STRIPE_KEY; delete process.env.BILLING_STRIPE_KEY; await closeOver(workspace, NOW); expect(await closed(workspace)).toBe(false); process.env.BILLING_STRIPE_KEY = key; await closeOver(workspace, NOW); expect(await closed(workspace)).toBe(true);
    });
    it("waits while Stripe cannot be reached", async () => {
      const { workspace } = await full(); stripe.before = async () => { throw new Error("Stripe does not answer right now."); }; await care(); await care(after(10)); expect(await closed(workspace)).toBe(false); stripe.before = async () => {}; await care(after(10.1)); expect(await closed(workspace)).toBe(true);
    });
    it("waits for two days when a checkout was completed and no plan has come of it yet", async () => {
      const { workspace } = await full(); await sql("update frondsight.billing set checkout_id = 'cs_1'"); await care(); await care(after(1.99)); expect(await closed(workspace)).toBe(false); await care(after(2)); expect(await closed(workspace)).toBe(true);
    });
    it("does nothing while somebody else is changing the plan", async () => {
      const { workspace } = await full(); await withLease(`billing:${workspace}`, () => care()); expect(await closed(workspace)).toBe(false); await care(after(1 / 288)); expect(await closed(workspace)).toBe(true);
    });
    it("needs a warning about this very end, a week ago", async () => {
      const { workspace } = await full(), warned = (period: Date, sent: Date) => sql("update frondsight.notices set period = $1, sent_at = $2 where kind = 'deleting'", [day(period), sent]);
      // The one about an earlier end does not count, so it is sent anew and the time to warn begins.
      await warned(before(400), before(350)); await care(); expect(await closed(workspace)).toBe(false); expect(mail().filter(line => line.includes("will be deleted on 12 March 2027"))).toHaveLength(1);
      await sql("delete from frondsight.notices where kind = 'deleting' and period <> $1", [day(before(60))]); await care(after(6.999)); expect(await closed(workspace)).toBe(false); expect(stripe.told).toEqual([]); await care(after(7)); expect(await closed(workspace)).toBe(true);
    });
    it("keeps everything as long as nobody can be warned, and says so to the operator", async () => {
      const { workspace, ids } = await full(); await sql("delete from frondsight.notices"); box.refuse = address => address.startsWith("person"); for (const days of [0, 1, 40]) await care(after(days)); expect(await closed(workspace)).toBe(false);
      expect((await sql("select text from frondsight.operator_notes where key like 'untold%'"))[0].text).toBe(`No admin of "${ids[5]}" (${workspace}) can be told by mail that its data will be deleted, so it stays until one of them can be. Make somebody else an admin of it, or write to them and close it yourself.`);
      // Nobody at all is the same.
      await sql("delete from frondsight.members"); await care(after(41)); await care(after(80)); expect(await closed(workspace)).toBe(false);
    });
    it("gives a plan that was bought between two looks its workspace back", async () => {
      const { workspace } = await full(); during(/from frondsight.notices where .* kind = 'deleting'/, () => sql("update frondsight.billing set status = 'active', plan = 'growth', events = 500000")); await care(); expect(await closed(workspace)).toBe(false);
    });
    it("sees a payment that is being written down at that very moment", async () => {
      const { workspace } = await full(); await beside([["update frondsight.billing set status = 'active', plan = 'growth', events = 500000"], ["update frondsight.workspaces set ended_at = null where id = $1", workspace]], () => closeOver(workspace, NOW)); expect(await closed(workspace)).toBe(false);
    });
    it("cannot be taken back once it was closed for its age, and lets nobody in", async () => {
      const { workspace, sites } = await full(); stripe.before = async what => { if (what === "end") throw new Error("Stripe does not answer right now."); }; await care(); expect(await closed(workspace)).toBe(true); expect(await count("sites", `id = '${sites[0]}'`)).toBe(1);
      await sql("update frondsight.workspaces set closed_at = closed_at - interval '1 year', delete_after = delete_after - interval '1 year'"); await expect(reopenWorkspace(workspace)).rejects.toThrow(/no closed workspace with this id that can still be opened/);
    });
  });
  it("tells the operator whom nobody could tell that everything is gone", async () => {
    const mine = await full(); box.refuse = () => true; await care(); expect(await count("workspaces")).toBe(0);
    expect((await sql("select key, text from frondsight.operator_notes where key like 'untold%'"))).toEqual([{ key: `untold deleted ${mine.workspace}`, text: `"${mine.ids[5]}" (${mine.workspace}) was deleted, and nobody could be told by mail. Write to them yourself: ${mine.ids[4]}@example.com.` }]);
  });
  it("can be done again after a backup was put back, tells nobody a second time, and is known for as long as after the first", async () => {
    // What removals apply does: the people leave at once, and the workspace is due.
    const { workspace, sites } = await full(), again = [["site", sites[0]], ["site", sites[1]], ["workspace", workspace]]; for (const [kind, id] of again) await insert("removed", { kind, id, at: before(30) });
    await sql("delete from frondsight.workspace_members"); await sql("update frondsight.workspaces set closed_at = $1, delete_after = $2", [NOW, before(1)]); await removeClosed(NOW);
    expect([await count("workspaces"), await count("operator_notes", "key like 'untold%'")]).toEqual([0, 0]); expect(mail()).toEqual([]); expect(console.error).not.toHaveBeenCalled();
    expect(await sql("select kind, id, at from frondsight.removed where id = any($1) order by kind, id", [again.map(([, id]) => id)])).toEqual(again.map(([kind, id]) => ({ kind, id, at: NOW })));
  });
  it("notes a site as well that came in while the others went", async () => {
    const id = await workspaceIn("ended", { closed_at: before(7), delete_after: before(0) }); during(/^select id from frondsight.sites where workspace_id/, () => makeSite("late", { workspace_id: id })); await removeClosed(NOW);
    expect(await sql("select kind, id from frondsight.removed order by kind")).toEqual([{ kind: "site", id: "late" }, { kind: "workspace", id }]);
  });
  it("is told once when another process does the last step at the same moment", async () => {
    const id = await workspaceIn("ended", { closed_at: before(7), delete_after: before(0) }); await join(id, "jo@example.com"); await beside([["delete from frondsight.workspaces where id = $1", id]], () => removeClosed(NOW));
    expect(await count("workspaces")).toBe(0); expect(mail()).toEqual([]); expect(await count("operator_notes")).toBe(0);
  });
});

describe("what is old", () => {
  /** As a process holds something, however that looks. */
  const holder = async () => (await withLease("x", () => sql("select holder from frondsight.leases where name = 'x'")))![0].holder as string;
  it("goes when its time is over, and not before", async () => {
    const member = (await makeMember("jo@example.com", "admin", await workspaceIn("open"))).id, id = (await sql("select id from frondsight.workspaces"))[0].id, year = (n: number, days = 0) => { const at = after(days); at.setUTCFullYear(at.getUTCFullYear() - n); return at; };
    for (const [name, days] of [["gone", -0.01], ["stays", 0.01]] as const) {
      await insert("mail_links", { kind: "reset", email: name, member_id: member, token_hash: name, expires_at: after(days) }); await insert("invitations", { workspace_id: id, email: name, role: "viewer", token_hash: name, invited_by: member, expires_at: after(days) });
      await insert("trials", { address_hash: name, used_at: year(2, days) }); await insert("operator_notes", { key: name, text: "x", noted_at: before(500), sent_at: after(days - 90) }); await insert("removed", { kind: "site", id: name, at: after(days - 42) });
      await insert("agreements", { workspace_id: id, company: name, country: "Sweden", accepted_by: "Jo", terms: "x", dpa: "x", accepted_at: year(30), workspace_deleted_at: year(10, days) }); for (const what of ["billing", "stripe-key"]) await insert("leases", { name: `${what}:${name}`, holder: await holder(), until: inDays(days - 1) });
    }
    // An agreement of a workspace that is still there, however old, and dates that others keep in the same table.
    await insert("agreements", { workspace_id: id, company: "runs", country: "Sweden", accepted_by: "Jo", terms: "x", dpa: "x", accepted_at: year(30) }); for (const [name, holder] of [["backup", "full"], ["round:care", "0f1e2d3c4b5a"]]) await insert("leases", { name, holder, until: before(400) });
    await care(); const kept = async (table: string, column: string) => (await sql(`select ${column} as name from frondsight.${table} order by 1`)).map(row => row.name);
    for (const [table, column] of [["mail_links", "email"], ["invitations", "email"], ["trials", "address_hash"], ["operator_notes", "key"], ["removed", "id"]]) expect(await kept(table, column), table).toEqual(["stays"]);
    expect(await kept("agreements", "company")).toEqual(["runs", "stays"]); expect(await kept("leases", "name")).toEqual(["backup", "billing:stays", "care:watch", "round:care", "stripe-key:stays"]);
  });
  it("goes also when something before it cannot", async () => {
    await insert("trials", { address_hash: "x", used_at: before(900) }); await insert("leases", { name: "billing:x", holder: await holder(), until: inDays(-9) }); const real = pool().query.bind(pool()) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (String(args[0]).startsWith("delete from frondsight.trials")) throw new Error("canceling statement due to lock timeout"); return real(...args); }) as never);
    await care(); expect([await count("trials"), await count("leases", "name = 'billing:x'")]).toEqual([1, 0]);
  });
  it("keeps the list of what was deleted while nobody knows how old the backups get", async () => {
    await insert("removed", { kind: "site", id: "x", at: before(400) }); delete process.env.BACKUP_DAYS; await care(); expect(await count("removed")).toBe(1); process.env.BACKUP_DAYS = "0"; await care(); expect(await count("removed")).toBe(0);
  });
  it("is an account that has been in no workspace for ninety days", async () => {
    const id = await workspaceIn("open"), alone = await makeMember("alone@example.com", "admin", null), back = await makeMember("back@example.com", "admin", null), since = async () => Object.fromEntries((await sql("select email, alone_since from frondsight.members")).map(row => [row.email.split("@")[0], row.alone_since])); await join(id);
    await care(); expect(await since()).toEqual({ alone: NOW, back: NOW, jo: null }); await care(after(5)); expect(await since()).toEqual({ alone: NOW, back: NOW, jo: null });
    // Somebody who comes back begins anew.
    await insert("workspace_members", { workspace_id: id, member_id: back.id, role: "viewer" }); await care(after(10)); expect((await since()).back).toBeNull(); await sql("delete from frondsight.workspace_members where member_id = $1", [back.id]); await care(after(20)); expect((await since()).back).toEqual(after(20));
    await care(after(89.99)); expect(await count("members")).toBe(3); await care(after(90)); expect(Object.keys(await since()).sort()).toEqual(["back", "jo"]); expect(await sql("select kind, id, at from frondsight.removed")).toEqual([{ kind: "member", id: alone.id, at: after(90) }]);
  });
  it("lets somebody stay who is taken into a workspace at that very moment", async () => {
    const id = await workspaceIn("open"), alone = await makeMember("alone@example.com", "admin", null); await sql("update frondsight.members set alone_since = $1", [before(100)]);
    await beside([["insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer')", id, alone.id]], care);
    expect(await count("members")).toBe(1); expect(await count("removed")).toBe(0); await care(after(1)); expect((await sql("select alone_since from frondsight.members"))[0].alone_since).toBeNull();
  });
});

describe("the operator", () => {
  const boss = () => box.letters.splice(0).filter(letter => letter.to[0] === "support@example.com"), sent = async () => (await sql("select key from frondsight.operator_notes where sent_at is not null order by key")).map(note => note.key);
  it("gets everything new in one mail, and at most one a day", async () => {
    await care(); expect(boss()).toEqual([]);
    await tellOperator("a", "The disk is full."); await care(); const [first] = boss(); expect(first.headers.subject).toBe("Something needs a look"); expect(first.text).toMatch(/^This was noted since the last mail like this one\. There is at most one a day\. The log has it at once\.\n\n- 20\d\d-\d\d-\d\d: The disk is full\.\n\n--\nYou get this because this address is SUPPORT_EMAIL of this service\. Acme AB,/);
    await tellOperator("b", "No backup."); await tellOperator("c", "Stripe says no."); await care(after(0.999)); expect(boss()).toEqual([]); expect(await sent()).toEqual(["a"]);
    await care(after(1)); const [second, ...more] = boss(); expect(more).toEqual([]); expect(second.headers.subject).toBe("2 things need a look"); expect(second.text).toMatch(/- \S+: No backup\.\n- \S+: Stripe says no\.\n/); expect(await sent()).toEqual(["a", "b", "c"]);
    // The same again is no news, and something else under the same key is.
    await tellOperator("a", "The disk is full."); await tellOperator("b", "Still no backup."); await care(after(2)); expect(boss().map(letter => letter.text.match(/^- .*/gm)!.map(line => line.slice(14)))).toEqual([["Still no backup."]]);
  });
  it("gets it later when the mail server is gone, and nothing is lost", async () => {
    await tellOperator("a", "The disk is full."); process.env.SMTP_URL = "smtp://127.0.0.1:1"; await care(); process.env.SMTP_URL = box.url; await care(after(0.9 / 24)); expect(boss()).toEqual([]); await care(after(1 / 24)); expect(boss()).toHaveLength(1);
  });
  it("hears of what changed while the mail was on its way with the next one", async () => {
    await tellOperator("a", "One disk is full."); during(/^select key, text, noted_at/, () => tellOperator("a", "Two disks are full.")); await care(); expect(boss()[0].text).toContain("One disk is full."); expect(await sent()).toEqual([]); await care(after(1)); expect(boss()[0].text).toContain("Two disks are full.");
  });
  it("is not written to without an address, and what is noted waits", async () => { await tellOperator("a", "The disk is full."); delete process.env.SUPPORT_EMAIL; await care(); process.env.SUPPORT_EMAIL = "support@example.com"; await care(after(1 / 288)); expect(boss()).toHaveLength(1); });
  it("has the server looked at once an hour, whatever else goes wrong", async () => {
    watch.mockClear(); stripe.before = async () => { throw new Error("Stripe does not answer right now."); }; for (const minutes of [0, 5, 55, 60, 65, 120]) await care(after(minutes / 1440)); expect(watch).toHaveBeenCalledTimes(3);
    watch.mockRejectedValueOnce(new Error("x")); await tellOperator("a", "The disk is full."); await care(after(1)); expect(boss()).toHaveLength(1);
  });
});
