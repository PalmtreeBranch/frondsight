/** What a service shows, and where: the start, the page of a workspace, the frames with their menus, and the sentences that an install of one's own says in another way. */
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as people from "../app/actions/people.ts";
import SiteLayout from "../app/[site]/layout.tsx";
import Settings from "../app/[site]/settings/page.tsx";
import { run } from "../app/actions/run.ts";
import New from "../app/new/page.tsx";
import NotFound from "../app/not-found.tsx";
import Home from "../app/page.tsx";
import WorkspacePage, { generateMetadata } from "../app/workspace/[id]/page.tsx";
import { Frame } from "../components/app/frame.tsx";
import { Providers } from "../components/app/providers.tsx";
import { SiteSwitcher, type ListedSite, type SwitcherLink } from "../components/app/site-switcher.tsx";
import { setTheme } from "../components/app/theme.ts";
import { Dialog } from "../components/arc/dialog/dialog.tsx";
import { Foot } from "../components/app/form-dialog.tsx";
import { PlaceFields } from "../components/workspace/people-place.tsx";
import { createKey } from "../lib/auth/keys.ts";
import { orderSites } from "../lib/auth/prefs.ts";
import * as billing from "../lib/billing/billing.ts";
import { hosted } from "../lib/core/env.ts";
import { supportEmail } from "../lib/operator.ts";
import { publicMessage } from "../lib/reports/mcp.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { setupState } from "../lib/setup.ts";
import { keyView } from "../lib/share/view.ts";
import { forgetStanding, type State } from "../lib/workspace/standing.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";

interface Item { id: string; label: string; items?: Item[]; detail?: string; name?: string }
interface Shell { workspace: { name: string; activeId: string; options: Item[]; actions?: Item[]; panel?: (close: () => void) => ReactNode }; nav: Item[]; sections: Item[]; activeId: string; itemHref: (id: string) => string; account: { name: string; detail?: string; menu: Item[] } }
/** What the frame was given that was drawn last. Its menus are not in a page before somebody opens them. */
let shell: Shell;
vi.mock("@/components/arc-pro/screen-shell/screen-shell", () => ({
  ScreenShell: (props: Shell & { sidebarFooter?: ReactNode; children: ReactNode }) => { shell = props; return createElement("div", null, props.sidebarFooter, props.children); },
  useScreenShell: () => ({ collapsed: false, compact: false, closeSidebar() {} }),
}));

let off = () => {};
beforeEach(reset);
afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); });
afterAll(stop);

/** A page as it stands in the root layout. */
const show = async (who: Browser, Page: unknown, params: Record<string, string> = {}, query: Record<string, string> = {}): Promise<string | 404> =>
  who.show(props => createElement(Providers, { service: { hosted: hosted(), support: supportEmail() ?? null }, children: createElement(Page as ComponentType<any>, props) }), params, query);
const page = (who: Browser, id: string, query: Record<string, string> = {}) => show(who, WorkspacePage, { id }, query);
/** The words of a page, without what holds them. */
const words = (html: string | 404) => String(html).replace(/<(script|style)[^>]*>.*?<\/\1>/gs, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
const labels = (items: Item[] = []) => items.map(item => item.label), ways = (items: Item[] = []) => items.map(item => [item.label, shell.itemHref(item.id)]);
const join = (workspace: string, member: { id: string }, role = "admin") => insert("workspace_members", { workspace_id: workspace, member_id: member.id, role });
const STATES: State[] = ["open", "trial", "active", "past_due", "ended", "new", "suspended"], LOCKED = ["ended", "new", "suspended"];

describe("the start", () => {
  const start = (who: Browser) => show(who, Home);

  it("shows visitors of a service what it is, and leads everybody else to what comes next for them", async () => {
    off = hostedOn(); expect(await start(await signedIn())).toContain('href="/login"');
    const full = await workspaceIn("active"), empty = await workspaceIn("trial"), over = await workspaceIn("ended"), fresh = await workspaceIn("new"); await makeSite("shop", { workspace_id: full }); await makeSite("old", { workspace_id: over });
    const of = async (...places: [string, "admin" | "viewer"][]) => { const member = await makeMember(`${places.flat().join("-")}@example.com`, "viewer", null); for (const [workspace, role] of places) await join(workspace, member, role); return start(await signedIn(member)); };
    expect(await of([full, "viewer"])).toBe("/shop"); expect(await of([over, "admin"], [full, "viewer"])).toBe("/shop");
    // Without a report to read: a first site, a plan, and somebody else who has to do it.
    expect(await of([empty, "admin"])).toBe(`/new?workspace=${empty}`); expect(await of([over, "admin"], [empty, "admin"])).toBe(`/new?workspace=${empty}`);
    expect(await of([over, "admin"])).toBe(`/workspace/${over}`); expect(await of([over, "viewer"])).toBe(`/workspace/${over}`); expect(await of([empty, "viewer"], [fresh, "admin"])).toBe(`/workspace/${fresh}`); expect(await of([empty, "viewer"])).toBe(`/workspace/${empty}`);
    expect(await of()).toBe("/workspace/new");
  });
  it("stays what it was on an install of one's own", async () => {
    expect(await start(await signedIn())).toBe("/setup"); const jo = await signedIn(await makeMember()); expect(await start(jo)).toBe("/new"); expect(await start(await signedIn())).toBe("/login"); await makeSite("shop"); expect(await start(jo)).toBe("/shop");
  });
});

describe("the page of a workspace", () => {
  it("is not there for anybody else, and not at all on an install of one's own", async () => {
    off = hostedOn(); const ours = await workspaceIn("active"), theirs = await workspaceIn("active", { name: "Theirs" }), gone = await workspaceIn("closed"), member = await makeMember("ann@example.com", "admin", ours), ann = await signedIn(member); await join(gone, member);
    for (const id of [theirs, gone, member.id, "x", "", "\0", "new"]) expect(await page(ann, id), id).toBe(404);
    expect(await page(ann, ours.toUpperCase())).toContain("Acme"); expect(await page(await signedIn(), ours)).toBe("/login"); expect(generateMetadata()).toEqual({ title: "Workspace" });
    off(); off = () => {}; for (const who of [ann, await signedIn()]) expect(await page(who, ours)).toBe(404); expect(generateMetadata()).toEqual({});
  });
  it("opens in every state, with the name, the id and whom to write to", async () => {
    off = hostedOn();
    for (const state of STATES) {
      const id = await workspaceIn(state, { name: "Acme <A/S>" }), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), vic = await signedIn(await makeMember("vic@example.com", "viewer", id));
      for (const [who, admin] of [[ann, true], [vic, false]] as const) {
        const shown = await page(who, id), read = words(shown); expect(read, state).toContain("Acme &lt;A/S&gt;"); expect(read, state).toContain(id); expect(shown, state).toContain("mailto:support@example.com"); expect(read, state).not.toContain("Test");
        for (const [label, there] of [["Plan", true], ["People", true], ["Data", admin], ["Rename", admin]] as const) expect(new RegExp(`>${label}<`).test(String(shown)), `${state} ${label}`).toBe(there);
        expect(LOCKED.includes(state), state).toBe(/reports are closed|reports and events wait/i.test(read)); expect(shell.activeId).toBe("");
      }
      // Whoever only reads has no use for that tab, also when they know its address.
      expect(words(await page(ann, id, { tab: "data" }))).toContain("The whole workspace"); expect(words(await page(vic, id, { tab: "data" }))).not.toContain("The whole workspace"); expect(words(await page(vic, id, { tab: "people" }))).toMatch(/Your role: Viewer Sees every report and changes nothing\. Only an admin sees the list of people here, and can change it\. Ask ann@example\.com\./);
    }
  });
  it("tells how it goes on where there is no site", async () => {
    off = hostedOn(); const id = await workspaceIn("trial"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), vic = await signedIn(await makeMember("vic@example.com", "viewer", id)); await makeMember("bo@example.com", "admin", id);
    expect(await page(ann, id)).toContain(`href="/new?workspace=${id}"`); const told = await page(vic, id); expect(told).not.toContain("/new"); expect(words(told)).toContain("An editor or an admin has to add the first one. Ask ann@example.com.");
    await makeSite("shop", { workspace_id: id }); for (const who of [ann, vic]) expect(words(await page(who, id))).not.toMatch(/first site|no site/);
    // Before there is a plan nobody can add one, so nobody is asked to.
    const over = await workspaceIn("new"); await join(over, { id: (await sql("select id from frondsight.members where email = 'ann@example.com'"))[0].id }); expect(await page(ann, over)).not.toContain("/new");
  });
  it("asks about a purchase before it says how the plan stands", async () => {
    off = hostedOn(); const id = await workspaceIn("ended"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)); expect(words(await page(ann, id))).toContain("The trial has ended");
    // Stripe takes its time, and the page waits for it.
    const asked = vi.spyOn(billing, "refreshForPage").mockImplementation(async () => { await new Promise(done => setTimeout(done, 200)); await insert("billing", { workspace_id: id, plan: "growth", interval: "month", events: 500_000, status: "active", period_end: inDays(30) }); });
    expect(words(await page(ann, id, { from: "stripe" }))).toContain("The plan with 500,000 events is paid by the month."); expect(asked.mock.calls).toEqual([[id, "stripe"]]);
  });
});

describe("the frame", () => {
  const Around = (member: { id: string; email: string }, workspace?: string) => () => createElement(Frame as unknown as ComponentType<any>, { member, workspace }, "the page"), nobody = () => signedIn();

  it("leads to everything of somebody with one workspace", async () => {
    off = hostedOn(); const id = await workspaceIn("trial", { name: "Acme" }), ann = await makeMember("ann@example.com", "admin", id), vic = await makeMember("vic@example.com", "viewer", id); await makeSite("shop", { workspace_id: id, name: "Shop" }); await makeSite("else", { workspace_id: await workspaceIn("active", { name: "Theirs" }) });
    expect(await show(await nobody(), Around(ann))).toContain("the page");
    expect(shell.workspace).toMatchObject({ name: "Acme", activeId: id }); expect(shell.workspace.options.map(place => place.name)).toEqual(["Acme"]); expect(labels(shell.workspace.actions)).toEqual(["New workspace"]);
    expect(ways(shell.nav)).toEqual([["Workspace", `/workspace/${id}`], ["Your account", "/account"], ["Help", ""]]); expect(labels(shell.sections)).toEqual(["Sites"]); expect(ways(shell.sections[0].items)).toEqual([["Shop", "/shop"], ["Add a site", `/new?workspace=${id}`]]);
    expect(shell.account).toMatchObject({ name: "ann@example.com", detail: "Admin" }); expect(labels(shell.account.menu)).toEqual(["Workspace", "Your account", "Help", "What is new", "Dark theme", "Same as the system", "Sign out"]);
    await show(await nobody(), Around(vic, id)); expect(shell.account.detail).toBe("Viewer"); expect(ways(shell.sections[0].items)).toEqual([["Shop", "/shop"]]);
    // While nothing can be read, what is left of a site is its settings, and there is no room for another one.
    await sql("update frondsight.workspaces set suspended_at = now()"); forgetStanding(id); await show(await nobody(), Around(ann, id)); expect(ways(shell.sections[0].items)).toEqual([["Shop settings", "/shop/settings"]]);
  });
  it("shows each of several workspaces with its sites until one is at hand", async () => {
    off = hostedOn(); const first = await workspaceIn("active", { name: "First" }), second = await workspaceIn("active", { name: "Second" }), ann = await makeMember("ann@example.com", "admin", first); await join(second, ann, "viewer"); await makeSite("shop", { workspace_id: second, name: "Shop" });
    await show(await nobody(), Around(ann)); expect(shell.workspace).toMatchObject({ name: "FrondSight", activeId: "" }); expect(labels(shell.nav)).toEqual(["Your account", "Help"]); expect(labels(shell.account.menu)).toEqual(["Your account", "Help", "What is new", "Dark theme", "Same as the system", "Sign out"]);
    expect(shell.sections.map(section => [section.label, ways(section.items)])).toEqual([["First", [["Workspace", `/workspace/${first}`], ["Add a site", `/new?workspace=${first}`]]], ["Second", [["Workspace", `/workspace/${second}`], ["Shop", "/shop"]]]]);
    await show(await nobody(), Around(ann, second)); expect(shell.workspace).toMatchObject({ name: "Second", activeId: second }); expect(shell.account.detail).toBe("Viewer"); expect(ways(shell.sections[0].items)).toEqual([["Shop", "/shop"]]);
  });
  it("has a place for somebody who is in no workspace", async () => {
    off = hostedOn(); await show(await nobody(), Around(await makeMember("jo@example.com", "viewer", null))); expect(shell.sections).toEqual([]); expect(shell.workspace.options).toEqual([]); expect(labels(shell.nav)).toEqual(["Your account", "Help"]); expect(shell.account.detail).toBeUndefined();
    // Without an address to write to there is nothing to offer.
    off(); off = hostedOn({ SUPPORT_EMAIL: undefined }); await show(await nobody(), Around(await makeMember("jo@example.com", "viewer", null))); expect(labels(shell.nav)).toEqual(["Your account", "Help"]);
  });
});

describe("the menu of a site", () => {
  const open = (who: Browser, site: string) => show(who, SiteLayout, { site });
  /** What the name at the top opens. */
  const list = () => { const { sites, siteId, to, after } = (shell.workspace.panel!(() => {}) as ReactElement<{ sites: ListedSite[]; siteId?: string; to: (id: string) => string; after: SwitcherLink[] }>).props; return { sites: sites.map(({ name, hosts, place }) => [name, hosts, place?.name]), ways: sites.map(site => to(site.id)), siteId, after: after.map(({ label, href }) => [label, href]) }; };

  it("leads from a site of a service to its workspace, and says in which one each site is", async () => {
    off = hostedOn(); const first = await workspaceIn("active", { name: "First" }), second = await workspaceIn("trial", { name: "Second" }), member = await makeMember("ann@example.com", "admin", first), ann = await signedIn(member);
    await makeSite("a", { workspace_id: first, name: "A", hostnames: ["a.example"] }); expect(await open(ann, "a")).toContain("On the site now"); expect(list()).toEqual({ sites: [["A", ["a.example"], undefined]], ways: ["/a"], siteId: "a", after: [["Add a site", `/new?workspace=${first}`]] });
    expect(labels(shell.account.menu)).toEqual(["Workspace", "Your account", "Help", "What is new", "Keyboard shortcuts", "Dark theme", "Same as the system", "Sign out"]);
    await join(second, member, "viewer"); await makeSite("b", { workspace_id: second, name: "B", hostnames: ["xn--rksmrgs-5wao1o.example", "b.example"] }); await makeSite("c", { workspace_id: first, name: "C" });
    await open(ann, "b"); expect(list()).toEqual({ sites: [["A", ["a.example"], "First"], ["C", [], "First"], ["B", ["räksmörgås.example", "b.example"], "Second"]], ways: ["/a", "/c", "/b"], siteId: "b", after: [["All sites", "/sites"]] }); expect(shell.account.detail).toBe("Viewer");
    // In their own order, and those of one workspace stand next to each other all the same.
    await orderSites(member.id, ["b", "c", "a"]); await open(ann, "a"); expect(list().sites.map(([name]) => name)).toEqual(["B", "C", "A"]); await orderSites(member.id, ["c", "b", "a"]); await open(ann, "a"); expect(list().sites.map(([name]) => name)).toEqual(["C", "A", "B"]);
  });
  it("shows no number and offers no new site while nothing can be read", async () => {
    off = hostedOn(); const id = await workspaceIn("ended"), ann = await signedIn(await makeMember("ann@example.com", "admin", id)); await makeSite("shop", { workspace_id: id }); expect(await open(ann, "shop")).not.toContain("On the site now"); expect(list().after).toEqual([]); expect(labels(shell.account.menu)).toContain("Workspace");
  });
  it("tells nobody how much was turned away for other sites than the one they are looking at", async () => {
    off = hostedOn(); const id = await workspaceIn("active"), pat = await signedIn(await makeMember("pat@example.com", "viewer", id, ["shop"])), site = await makeSite("shop", { workspace_id: id }), whole = async () => ((await reportByName("get_overview")!.run(site, { range: "7d" }, keyView(["read"]))) as { gap?: string }).gap;
    await insert("usage", { workspace_id: id, day: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10), events: 9, refused: 1_204 }); expect(await open(pat, "shop")).toContain("1,204 events from "); expect(await whole()).toMatch(/^1,204 events from /);
    await makeSite("other", { workspace_id: id }); const shown = await open(pat, "shop"); expect(shown).toMatch(/Some events from [^<]+ were not taken in, so that day shows too little/); expect(shown).not.toMatch(/1,?204/); expect(await whole()).toMatch(/^Some events from /);
  });
  it("stays what it was on an install of one's own", async () => {
    await makeSite("shop", { name: "Shop", hostnames: ["shop.example"] }); const ann = await signedIn(await makeMember()), shown = await open(ann, "shop"); expect(shown).toContain("On the site now"); expect(shown).not.toMatch(/workspace/i);
    expect(labels(shell.account.menu)).toEqual(["Your account", "Help", "What is new", "Keyboard shortcuts", "Dark theme", "Same as the system", "Sign out"]); expect(list()).toEqual({ sites: [["Shop", ["shop.example"], undefined]], ways: ["/shop"], siteId: "shop", after: [["Add a site", "/new"]] });
  });
});

describe("a new site", () => {
  it("can be put into a workspace that is open, and leads to the plan of one that is not", async () => {
    off = hostedOn(); const over = await workspaceIn("ended", { name: "Over" }), member = await makeMember("ann@example.com", "admin", over), ann = await signedIn(member); expect(await show(ann, New)).toBe(`/workspace/${over}`); expect(await show(ann, New, {}, { workspace: over })).toBe(`/workspace/${over}`);
    // The only one that takes a site is named in the form, or the action would ask which of the two is meant.
    const first = await workspaceIn("active", { name: "First" }); await join(first, member); expect(await show(ann, New)).toContain(`<input type="hidden" name="workspace" value="${first}"/>`); expect(shell.workspace.name).toBe("First"); expect(await show(ann, New, {}, { workspace: over })).toBe(`/workspace/${over}`);
    const second = await workspaceIn("active", { name: "Second" }); await join(second, member); const asked = await show(ann, New); expect(asked).not.toContain('type="hidden" name="workspace"'); expect(words(asked)).toContain("Workspace"); expect(shell.workspace.name).toBe("FrondSight");
    // Whoever runs one and only reads in the other is asked to turn to an admin of that other one, and gets no form for it.
    const read = await workspaceIn("active", { name: "Read" }); await join(read, member, "viewer"); await makeMember("bo@example.com", "admin", read);
    const told = await show(ann, New, {}, { workspace: read }); expect(words(told)).toContain("Only an editor or an admin who is in for every site can add one. Read Ask bo@example.com."); expect(told).not.toMatch(/<form|<input/); expect(shell.workspace.name).toBe("Read");
  });
  it("is refused to a viewer in words that are true, whether there are sites or not", async () => {
    const vic = await signedIn(await makeMember("vic@example.com", "viewer")); expect(words(await show(vic, New))).toMatch(/No site yet An editor or an admin has to add the first site\. Sign out$/); await makeSite("shop");
    const told = await show(vic, New); expect(words(told)).toContain("Only an editor or an admin who is in for every site can add one."); expect(words(told)).not.toMatch(/No site yet|first site/); expect(told).toContain('href="/"');
    // Somebody whose only site was deleted has no page with a menu left, and still has to get out.
    const eve = await signedIn(await makeMember("eve@example.com", "editor", undefined, ["gone"])); expect(await show(eve, Home)).toBe("/new"); expect(words(await show(eve, New))).toMatch(/No site left None of your sites here is left\. Sign out$/);
  });
});

it("has nothing in the list of sites but what can be chosen, and says beside it what a search found", () => {
  const html = renderToStaticMarkup(createElement(SiteSwitcher, { sites: [], to: id => `/${id}`, after: [], onClose() {} })), list = /<div[^>]* role="listbox".*?<\/div>/.exec(html)![0];
  expect(list).toContain('aria-hidden="true">No site is called that.</p>'); expect(list).not.toContain('role="status"'); expect(html.replace(list, "")).toMatch(/<span[^>]* role="status"><\/span>/);
});

it("shows which sites somebody is in for before the others, when there are too many to see at once", () => {
  const order = (most: number, ticked: string[]) => { const sites = Array.from({ length: most }, (_, i) => ({ id: `s${i + 1}`, name: `Site ${i + 1}`, host: null })); return [...renderToStaticMarkup(createElement(PlaceFields, { place: { role: "viewer", all: false, ticked }, onChange() {}, sites })).matchAll(/>Site (\d+)</g)].map(([, n]) => Number(n)); };
  expect(order(9, ["s7", "s3"])).toEqual([3, 7, 1, 2, 4, 5, 6, 8, 9]); expect(order(9, [])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]); expect(order(3, ["s3"])).toEqual([1, 2, 3]);
});

it("says why nothing was saved in the part of a long dialog that stays in sight", () => {
  const html = renderToStaticMarkup(createElement(Dialog, { open: true }, createElement(Foot, { submit: "Save", busy: false, error: "The server did not answer." }))), css = readFileSync(new URL("../components/app/form-dialog.module.css", import.meta.url), "utf8"), foot = /^<div class="([^"]*)">/.exec(html)![1];
  expect(foot).toContain("foot"); expect(/\n\.foot \{[^}]*\}/.exec(css)![0]).toMatch(/position: sticky;.* bottom: 0;/); expect(words(html)).toBe("The server did not answer. Save Cancel");
});

describe("a question about somebody whom another admin takes out in the meantime", () => {
  it("is refused, and has the list behind it drawn anew all the same", async () => {
    const id = await workspaceIn("active"), ann = await makeMember("ann@example.com", "admin", id), page = await signedIn(ann), carl = await makeMember("carl@example.com", "viewer", id), place = { role: "editor" as const, sites: null };
    expect(await page.run(() => people.changeMember(id, carl.id, place, []))).toMatchObject({ ok: true, role: "editor" }); expect(page.drawn).toBe(1); await sql("delete from frondsight.workspace_members where member_id = $1", [carl.id]);
    expect(await page.run(() => people.changeMember(id, carl.id, place, []))).toEqual({ ok: false, error: "This person no longer has access." }); expect(page.drawn).toBe(2);
    // To take them out is what the other one wanted too, so that is no refusal.
    expect(await page.run(() => people.removeMember(id, carl.id, []))).toEqual({ ok: true, withdrawn: [], ended: [] }); expect(page.drawn).toBe(3);
  });
});

describe("the theme", () => {
  // It stands in the head of every page as text, so nothing from around it may be missing there.
  it("is the chosen one, or else the one of the system, and light when neither can be read", () => {
    const theme = (chosen: string | null, dark: boolean, broken = false) => {
      const root = { dataset: {} as { theme?: string } }; runInNewContext(`(${setTheme})()`, { document: { documentElement: root }, localStorage: { getItem: () => { if (broken) throw new Error("private window"); return chosen; } }, matchMedia: () => ({ matches: dark }) }); return root.dataset.theme;
    };
    expect([theme(null, true), theme(null, false), theme("light", true), theme("dark", false), theme("blue", true), theme(null, true, true)]).toEqual(["dark", "light", "light", "dark", "dark", "light"]);
  });
});

describe("what a service says in another way", () => {
  it("names somebody to write to instead of the log of the server", async () => {
    const fails = async () => run(async () => { throw new TypeError("x is not a function"); }), report = () => publicMessage(Object.assign(new Error("relation does not exist"), { code: "42P01" })), log = vi.spyOn(console, "error").mockImplementation(() => {}), jo = await signedIn();
    expect(await fails()).toEqual({ ok: false, error: "That did not work. The server log has the details." }); expect(await run(async () => { throw new Error("Connection terminated unexpectedly"); })).toEqual(await fails()); expect(await run(async () => { throw new Error("This name is taken."); })).toEqual({ ok: false, error: "This name is taken." }); expect(report()).toBe("The report could not be made. The server log has the details."); expect(words(await show(jo, NotFound))).toContain("Go to the overview");
    off = hostedOn(); expect(await fails()).toEqual({ ok: false, error: "That did not work. Try again in a moment. If it happens again, write to support@example.com." }); expect(report()).toBe("The report could not be made. Try again in a moment. If it happens again, write to support@example.com."); expect(await show(jo, NotFound)).toContain("mailto:support@example.com"); expect(log).toHaveBeenCalledTimes(6);
  });
  it("says who made each key, as long as they are still there", async () => {
    off = hostedOn(); const id = await workspaceIn("active"), ann = await makeMember("ann@example.com", "admin", id), bo = await makeMember("bo@example.com", "admin", id); await makeSite("shop", { workspace_id: id }); await createKey("shop", "Mine", "read", ann.id); await createKey("shop", "Theirs", "read", bo.id);
    const keys = async () => words(await show(await signedIn(ann), Settings, { site: "shop" }, { tab: "api" })); expect(await keys()).toMatch(/Mine fs_read_\S+ … Read\. Test\. You made it, [^.]+\. Never used\./); expect(await keys()).toMatch(/Theirs fs_read_\S+ … Read\. Test\. Made by bo@example\.com, /);
    // Whoever is gone is not named any more, and their key opens nothing until an admin takes it over.
    await sql("delete from frondsight.workspace_members where member_id = $1", [bo.id]); expect(await keys()).not.toContain("bo@example.com"); expect(await keys()).toContain("Theirs Opens nothing");
  });
  it("tells why no visit comes in, instead of waiting for one", async () => {
    off = hostedOn(); const ended = await workspaceIn("ended", { ended_at: inDays(-20) }), going = await workspaceIn("ended"), site = await makeSite("shop", { workspace_id: ended });
    expect((await setupState(site)).stopped).toBe("The trial of this workspace has ended, so nothing is taken in any more. An admin can choose a plan."); expect(await setupState(await makeSite("other", { workspace_id: going }))).not.toHaveProperty("stopped");
    // The page says so itself, and does not wait for the browser to ask.
    const ann = await signedIn(await makeMember("ann@example.com", "admin", ended)), tracking = async () => words(await show(ann, Settings, { site: "shop" }, { tab: "install" })); expect(await tracking()).toContain("so nothing is taken in any more."); expect(await tracking()).not.toContain("Waiting for the first visit");
    await sql("update frondsight.workspaces set ended_at = null, trial_ends_at = now() + interval '3 days' where id = $1", [ended]); forgetStanding(ended); expect(await tracking()).toContain("Waiting for the first visit");
  });
});

describe("the name of a workspace", () => {
  it("is changed by its admins, also while it is locked, and kept fit for a mail", async () => {
    off = hostedOn(); const id = await workspaceIn("suspended", { name: "Before" }), ann = await signedIn(await makeMember("ann@example.com", "admin", id)), other = await workspaceIn("active", { name: "Theirs" }), name = async (of = id) => (await sql("select name from frondsight.workspaces where id = $1", [of]))[0].name;
    expect(await ann.run(() => people.renameWorkspace(id, "  Acme \n A/S "))).toEqual({ ok: true, name: "Acme A/S" }); expect(await name()).toBe("Acme A/S");
    for (const bad of ["", " ", "x".repeat(61), "https://evil.example", "evil.example/now", "a@b", null, {}] as string[]) expect(await ann.run(() => people.renameWorkspace(id, bad)), bad).toMatchObject({ ok: false }); expect(await name()).toBe("Acme A/S");
    expect(await ann.run(() => people.renameWorkspace(other, "Mine"))).toEqual({ ok: false, error: "This workspace no longer exists." }); expect(await name(other)).toBe("Theirs");
  });
  it("is nothing that an install of one's own knows", async () => {
    const ann = await signedIn(await makeMember()); expect(await ann.run(async () => people.renameWorkspace(await homeWorkspace(), "Acme"))).toEqual({ ok: false, error: "This install does not offer that." });
  });
});
