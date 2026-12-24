import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { endMyMorning, saveMyMorning, sendMyMorning, wantThisMail } from "../app/actions/mails.ts";
import { mailsTo, wantMail } from "../lib/alerts/mine.ts";
import { morningOf, saveMorning } from "../lib/alerts/morning.ts";
import { stoppedAt } from "../lib/alerts/stops.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { plain } from "./chat-services.ts";
import { openMailbox } from "./mailbox.ts";

let off = () => {}, box: Awaited<ReturnType<typeof openMailbox>>, mine: string, theirs: string;
beforeEach(async () => { box = await openMailbox(); off = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" }); await reset(); [mine, theirs] = [await workspaceIn("open"), await workspaceIn("open")]; });
afterEach(async () => { off(); await box.close(); }); afterAll(stop);
const site = (id: string, workspace_id: string, over: object = {}) => makeSite(id, { name: id.toUpperCase(), workspace_id, ...over });
const kinds = async (me: { id: string; email: string }) => (await mailsTo(me)).map(({ id, kinds }) => [id, kinds.map(({ kind, stopped }) => (stopped ? `no ${kind}` : kind)).join(", ")]);
const text = (html: string) => plain(html.replace(/<!--.*?-->/gs, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));
const chosen = (over: Record<string, string> = {}, sites = ["s1"]) => { const data = form({ hour: "7", timezone: "Europe/Stockholm", way: "mail", ...over }); for (const id of sites) data.append("site", id); return data; };

describe("the mails that somebody gets", () => {
  it("are those of the sites that write to them, in the kinds that are really sent", async () => {
    const jo = await makeMember("jo@example.com", "viewer", mine), me = { id: jo.id, email: jo.email }, names = { subject: null, body: null, to_whom: { slack: false, members: [jo.id], mails: [], hooks: [], phones: false } }; await insert("workspace_members", { workspace_id: theirs, member_id: jo.id, role: "viewer", only_sites: ["t1"] });
    for (const id of ["s1", "s2", "s3", "s4"]) await site(id, mine); for (const id of ["t1", "t2"]) await site(id, theirs, { alert_emails: ["jo@example.com"] }); expect(await kinds(me)).toEqual([["t1", "alerts"]]);
    await sql("update frondsight.sites set alert_emails = '{ann@example.com,jo@example.com}', weekly_summary = true where id = 's1'"); await sql("update frondsight.sites set alert_emails = '{ann@example.com}', weekly_summary = true, monthly_summary = true where id = 's2'");
    await sql("update frondsight.sites set alert_emails = '{JO@example.com}', monthly_summary = true where id = 's3'"); await insert("alert_rules", { site_id: "s2", name: "Pay", kind: "payment", config: {}, ...names }); await insert("alert_rules", { site_id: "s4", name: "Off", kind: "payment", config: {}, enabled: false, ...names });
    // Site 2 names them in an alert only, so a summary is nothing that they could stop. An alert that is off sends nothing.
    expect(await kinds(me)).toEqual([["s1", "alerts, weekly"], ["s2", "alerts"], ["s3", "alerts, monthly"], ["t1", "alerts"]]);
    await wantMail(me, "s1", "weekly", false); await wantMail(me, "s1", "weekly", false); await wantMail(me, "s2", "alerts", false); expect(await kinds(me)).toEqual([["s1", "alerts, no weekly"], ["s2", "no alerts"], ["s3", "alerts, monthly"], ["t1", "alerts"]]);
    expect(await stoppedAt("ann@example.com", ["s1", "s2"])).toEqual({ s1: [], s2: [] }); await wantMail(me, "s1", "weekly", true); expect((await kinds(me))[0]).toEqual(["s1", "alerts, weekly"]);
    await sql("update frondsight.sites set closed_at = now() where id = 's1'"); await sql("delete from frondsight.workspace_members where workspace_id = $1", [theirs]); expect(await kinds(me)).toEqual([["s2", "no alerts"], ["s3", "alerts, monthly"]]);
  });
  it("cannot be stopped at a site that they may not see, and nobody learns that it exists", async () => {
    await site("s1", mine); await site("t1", theirs, { alert_emails: ["bob@example.com"] }); const jo = await signedIn(await makeMember("jo@example.com", "viewer", mine)), nobody = await signedIn(), gone = { ok: false, error: "This site is not on your list any more. Reload the page." };
    for (const id of ["t1", "nowhere", "", null, { a: 1 }, ["s1"], "x\0"] as string[]) for (const wanted of [false, true]) expect(await jo.run(() => wantThisMail(id, "alerts", wanted)), JSON.stringify(id)).toEqual(gone);
    for (const kind of ["morning", "constructor", "", null, "WEEKLY"] as string[]) expect(await jo.run(() => wantThisMail("s1", kind, false)), String(kind)).toEqual(gone);
    expect((await sql("select count(*)::int as count from frondsight.mail_stops"))[0].count).toBe(0); expect(await jo.run(() => wantThisMail("s1", "alerts", false))).toEqual({ ok: true }); expect((await sql("select count(*)::int as count from frondsight.mail_stops"))[0].count).toBe(1);
    for (const work of [() => wantThisMail("s1", "alerts", false), () => saveMyMorning(chosen()), () => endMyMorning(), () => sendMyMorning()]) expect(await nobody.run(work)).toMatch(/^\/login/);
  });
});

describe("the numbers of every morning", () => {
  it("are switched on, sent for a look and switched off by whoever wants them, for themselves alone", async () => {
    await site("s1", mine); await site("s2", mine); await site("t1", theirs); await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, entry_path, exit_path, channel) select gen_random_uuid(), 's1', 'v', now() - interval '3 days', now() - interval '3 days', 1, '/', '/', 'Direct'");
    const jo = await makeMember("jo@example.com", "viewer", mine), ann = await makeMember("ann@example.com", "admin", mine), [her, him] = [await signedIn(ann), await signedIn(jo)];
    expect(await him.run(() => saveMyMorning(chosen({}, ["s1", "t1"])))).toEqual({ ok: true }); expect(await morningOf(jo.id)).toMatchObject({ hour: 7, timezone: "Europe/Stockholm", sites: ["s1"], way: "mail" });
    expect(await her.run(() => sendMyMorning())).toEqual({ ok: false, error: "Switch the message on first." }); expect(await him.run(() => sendMyMorning())).toEqual({ ok: true }); expect(box.letters.map(letter => [letter.headers.to, plain(letter.headers.subject)])).toEqual([["jo@example.com", "Yesterday on S1: 0 visitors"]]);
    expect(await her.run(() => endMyMorning())).toEqual({ ok: true }); expect(await morningOf(jo.id)).toBeDefined(); expect(await him.run(() => saveMyMorning(chosen({ hour: "30" })))).toEqual({ ok: false, error: "Choose an hour." });
    expect(await him.run(() => endMyMorning())).toEqual({ ok: true }); expect(await morningOf(jo.id)).toBeUndefined();
  });
  const account = async (who: Browser) => String(await who.show((await import("../app/account/page.tsx")).default));
  it("stand under the account, with every site that one may see and its workspace where there are several", async () => {
    await site("s1", mine, { alert_emails: ["jo@example.com"], weekly_summary: true }); await site("t1", theirs); await site("t2", theirs); const jo = await makeMember("jo@example.com", "admin", mine), him = await signedIn(jo);
    let shown = await account(him); expect(shown).toContain('aria-label="Every Monday: mails about S1"'); expect(shown).not.toContain("On the first of a month"); expect(shown).toContain('name="site" value="s1"'); expect(text(shown)).toContain("|Switch on|"); expect(text(shown)).not.toContain("|Switch off|");
    await sql("update frondsight.workspaces set name = case when id = $1 then 'Acme' else 'Umbrella' end", [mine]); await insert("workspace_members", { workspace_id: theirs, member_id: jo.id, role: "viewer" }); await wantMail(jo, "s1", "weekly", false); await saveMorning(jo.id, { hour: 23, timezone: "Pacific/Auckland", sites: ["s1"], way: "mail" });
    shown = await account(him); expect(shown).toContain('value="t1"'); expect(shown).toMatch(/aria-checked="false"[^>]*aria-label="Every Monday: mails about S1"|aria-label="Every Monday: mails about S1"[^>]*aria-checked="false"/); expect(text(shown)).toContain("|S1|In Acme|"); expect(text(shown)).toContain("|In Umbrella|");
    expect(text(shown)).toMatch(/\|It is on\. The next one comes (\|)?(today|tomorrow) at 23:00/); expect(text(shown)).toContain("By the clock in Pacific/Auckland."); expect(text(shown)).toContain("|Switch off|");
    await sql("update frondsight.mornings set last_error = 'It was too late in the day, so it was left out.'"); expect(await account(him)).toContain("It was too late in the day, so it was left out.");
    // Without any site there is nothing to say.
    await sql("delete from frondsight.workspace_members where member_id = $1", [jo.id]); expect(await account(him)).not.toContain("Every morning");
  });
  it("stand beside the devices on an install of one's own, and say what is missing where mail is not set up", async () => {
    off(); off = hostedOn({ HOSTED: undefined, SMTP_URL: "", MAIL_FROM: "" }); await reset(); await site("s1", await homeWorkspace(), { alert_emails: ["ann@example.com"] }); const ann = await signedIn(await makeMember("ann@example.com", "admin", await homeWorkspace()));
    const team = async () => String(await ann.show((await import("../app/[site]/settings/page.tsx")).default, { site: "s1" }, { tab: "team" })); let shown = await team(); expect(shown).toContain("Every morning"); expect(shown).toContain("Email needs SMTP_URL and MAIL_FROM on the server."); expect(shown).not.toMatch(/Switch on</);
    expect(shown).toContain('aria-label="Alerts: mails about S1"'); vi.stubEnv("SMTP_URL", box.url); vi.stubEnv("MAIL_FROM", "stats@example.com"); shown = await team(); expect(shown).toMatch(/Switch on</); expect(shown).not.toContain("Email needs SMTP_URL"); vi.unstubAllEnvs();
  });
});
