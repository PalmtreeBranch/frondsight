/**
 * A connection can reach further than the site it is made for: into a database of the same server, into the own network, into
 * the account of somebody who looks after many websites. Whoever is in for one site gets no further than that site through it.
 */
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { createServer, type AddressInfo, type Server } from "node:net";
import { createElement, type ComponentType } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteSource, lookAtSource, saveSource, testSource } from "../app/actions/sources.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { Providers } from "../components/app/providers.tsx";

/** What the parts that run in the browser are given. All of it stands in the page, shown or not. */
const { given, watched } = vi.hoisted(() => { const given: unknown[] = []; return { given, watched: (parts: Record<string, any>) => Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, (props: object) => { given.push([name, props]); return part(props); }])) }; });
vi.mock("@/components/app/source-card", async real => watched(await real<object>()));
vi.mock("@/components/app/source-builder", async real => watched(await real<object>()));

beforeEach(reset);
afterAll(stop);

describe("the databases of an install of one's own", () => {
  const mapping = JSON.stringify({ events: [{ name: "orders", table: "shop.orders", id: "id", cursor: "at", time: "at", event: "ordered", account: "team_id" }] });
  const NAMES = ["SOURCE_MINE_URL", "SOURCE_THEIRS_URL", "SOURCE_FREE_URL"], REFUSED = "Only an editor or an admin who is in for every site can connect a database here. Ask kim@example.com.";
  let server: Server, knocks = 0, eve: Browser, max: Browser, kim: Browser, mine: string;
  beforeAll(async () => {
    server = createServer(socket => { knocks++; socket.destroy(); }); await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
    for (const name of NAMES) process.env[name] = `postgres://${name.toLowerCase()}:open-sesame@127.0.0.1:${(server.address() as AddressInfo).port}/shop`;
  });
  afterAll(async () => { for (const name of NAMES) delete process.env[name]; await new Promise(done => { server.close(done); }); });
  beforeEach(async () => {
    knocks = 0; given.length = 0;
    await makeSite("s1"); await makeSite("s2"); kim = await signedIn(await makeMember("kim@example.com")); eve = await signedIn(await makeMember("eve@example.com", "editor", undefined, ["s1"])); max = await signedIn(await makeMember("max@example.com", "editor"));
    for (const who of [kim, eve, max]) who.finishes = false;
    mine = (await insert("sources", { site_id: "s1", name: "Ours", url_env: "SOURCE_MINE_URL", mapping })).id as string; await insert("sources", { site_id: "s2", name: "Theirs", url_env: "SOURCE_THEIRS_URL", mapping });
  });
  const tab = async (who: Browser) => { const html: string = await who.show(props => createElement(Providers, { service: { hosted: false, support: undefined }, children: createElement(Settings as ComponentType<any>, props) } as any), { site: "s1" }, { tab: "database" }); return html.replace(/<(style|script)\b.*?<\/\1>/gs, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "); };
  const tries = (name: string, id: string | null = null): (() => Promise<unknown>)[] => [() => lookAtSource("s1", id, name), () => testSource("s1", { id, url_env: name, mapping }), () => saveSource("s1", id, { name: "Mine now", url_env: name, mapping })];

  it("are named to whoever is in for every site, and not to somebody who is in for one", async () => {
    const seen = await tab(eve); expect(seen).toContain("Ours"); expect(seen).toContain(REFUSED.replace("example.com.", "example.com .")); expect(seen).not.toContain("Connect another database");
    const told = JSON.stringify(given); expect(told).toContain("SOURCE_MINE_URL"); for (const name of ["SOURCE_THEIRS_URL", "SOURCE_FREE_URL", "Theirs", "open-sesame"]) { expect(told).not.toContain(name); expect(seen).not.toContain(name); }
    for (const who of [max, kim]) { given.length = 0; expect(await tab(who)).toContain("Connect another database"); expect(JSON.stringify(given)).toContain("SOURCE_THEIRS_URL"); expect(JSON.stringify(given)).toContain("SOURCE_FREE_URL"); }
    // With nothing connected there is nothing to choose from, and the way out is named.
    await sql("delete from frondsight.sources where site_id = 's1'"); given.length = 0; const empty = await tab(eve); expect(empty).toContain("Only an editor or an admin who is in for every site can connect a database here."); expect(empty).not.toContain("SOURCE_"); expect(given).toEqual([]);
  });
  it("are refused in the same words whether there is such a setting or not, and nobody knocks at one", async () => {
    for (const name of ["SOURCE_THEIRS_URL", "SOURCE_FREE_URL", "SOURCE_NOT_THERE_URL", "DATABASE_URL", ""]) for (const id of [null, mine]) for (const work of tries(name, id)) expect(await eve.run(work), name).toEqual({ ok: false, error: REFUSED });
    expect(knocks).toBe(0); expect(await sql("select site_id, name, url_env from frondsight.sources order by site_id")).toEqual([{ site_id: "s1", name: "Ours", url_env: "SOURCE_MINE_URL" }, { site_id: "s2", name: "Theirs", url_env: "SOURCE_THEIRS_URL" }]);
    // Somebody who is in for every site gets as far as before.
    for (const who of [max, kim]) { const before = knocks; expect(await who.run(() => lookAtSource("s1", null, "SOURCE_FREE_URL"))).toMatchObject({ ok: false, error: expect.not.stringMatching(/^Only an editor/) }); expect(knocks).toBeGreaterThan(before); }
  });
  it("can be changed where they are connected, until an admin takes one away", async () => {
    expect(await eve.run(() => lookAtSource("s1", mine, "SOURCE_MINE_URL"))).toMatchObject({ ok: false, error: expect.not.stringMatching(/^Only an editor/) }); expect(knocks).toBeGreaterThan(0);
    expect(await eve.run(() => saveSource("s1", mine, { name: "Our shop", url_env: "SOURCE_MINE_URL", mapping }))).toEqual({ ok: true, id: mine });
    expect(await kim.run(() => deleteSource("s1", mine))).toMatchObject({ ok: true }); const before = knocks;
    for (const work of tries("SOURCE_MINE_URL")) expect(await eve.run(work)).toEqual({ ok: false, error: REFUSED }); expect(knocks).toBe(before);
  });
});
