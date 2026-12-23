import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { admin, hostedOn, inDays, insert, makeMember, makeSite, own, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { front, leave, network } from "./strangers.ts";
import { deleteSource, lookAtSource, saveSource, syncNow, testSource, toggleSource } from "../app/actions/sources.ts";
import { siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { readSource } from "../lib/sync/run.ts";
import { listSources } from "../lib/sync/status.ts";

/** The user that the customer has at hand, who may do everything, and the one that the SQL makes. */
const OWNER = own("test_shop"), READER = own("test_shop_reads"), { pathname } = new URL(process.env.TEST_DATABASE_URL!), address = (user: string, host = "db.example.com") => `postgres://${user}:open-sesame@${host}:5432${pathname}`;
const mapping = JSON.stringify({ accounts: [{ name: "teams", table: "shop.teams", id: "id", account: "id", props: { plan: "plan" } }], events: [{ name: "orders", table: "shop.orders", id: "id", cursor: "at", time: "at", event: "ordered", account: "team_id" }] });
const clean = [OWNER, READER].map(role => `do $$ begin if exists (select 1 from pg_roles where rolname = '${role}') then execute 'drop owned by ${role}; drop role ${role}'; end if; end $$;`).join("\n");
beforeAll(() => admin(`drop schema if exists shop cascade; ${clean} create role ${OWNER} login password 'open-sesame'; create role ${READER} login password 'open-sesame'; create schema shop authorization ${OWNER};
  create table shop.teams (id text primary key, plan text); create table shop.orders (id int primary key, team_id text, at timestamptz); alter table shop.teams owner to ${OWNER}; alter table shop.orders owner to ${OWNER};
  insert into shop.teams values ('t1', 'pro'), ('t2', 'free'); insert into shop.orders select i, 't' || 1 + i % 2, now() - i * interval '1 day' from generate_series(1, 20) i; grant usage on schema shop to ${READER}; grant select on shop.teams, shop.orders to ${READER}`));
afterAll(async () => { await admin(`drop schema shop cascade; ${clean}`); await stop(); });

describe("a customer who connects a database", () => {
  let off = () => {}, jo: Browser, workspace: string, seen: ReturnType<typeof network>; const said: unknown[] = [];
  /** What the browser gets. The password must be in none of it. */
  const ask = async (work: () => Promise<unknown>, who = jo) => { const result = await who.run(work); said.push(result); return result; };
  beforeEach(async () => {
    await reset(); off = hostedOn(); workspace = await workspaceIn("active"); await makeSite("s1", { workspace_id: workspace }); jo = await signedIn(await makeMember("jo@example.com", "admin", workspace)); jo.finishes = false;
    const port = await front(); seen = network({ "db.example.com": ["8.8.8.8"], "copy.example.com": ["1.1.1.1"] }, { "8.8.8.8": port, "1.1.1.1": port }); vi.spyOn(limits.connect, "allow").mockReturnValue(true);
  });
  afterEach(async () => { expect(JSON.stringify(said.splice(0))).not.toContain("open-sesame"); expect(jo.later).toEqual([]); vi.restoreAllMocks(); off(); await leave(); });
  const connect = async (host?: string) => (await ask(() => saveSource("s1", null, { name: "Shop", url_env: address(READER, host), mapping }))).id as string;

  it("pastes the address, picks what is read, and gives a user who can only read", async () => {
    expect(await ask(() => lookAtSource("s1", null, address(OWNER)))).toMatchObject({ ok: true, former: undefined, tables: expect.arrayContaining([expect.objectContaining({ name: "shop.orders" })]) });
    const tried = await ask(() => testSource("s1", { url_env: address(OWNER), mapping })); expect(tried).toMatchObject({ ok: true, check: { ok: true, mighty: true, user: OWNER }, login: expect.any(String), grants: expect.stringMatching(/create role/) });
    expect(await ask(() => saveSource("s1", null, { name: "Shop", url_env: address(OWNER), mapping }))).toMatchObject({ ok: false, error: expect.stringMatching(/could also change your data/) }); expect(await listSources("s1")).toEqual([]);
    const id = await connect(); expect((await listSources("s1"))[0]).toMatchObject({ id, name: "Shop", doing: "waiting", url_env: "", address: `${READER}@db.example.com:5432${pathname}` });
    expect(await readSource(id)).toMatchObject({ events: 20 }); await expectCounted(workspace);
  });

  it("changes what is read without giving the address again, and only the one of their own site", async () => {
    const id = await connect(), next = mapping.replace("ordered", "bought"); await makeSite("s2", { workspace_id: workspace }); const gone = { ok: false, error: "This database was disconnected in the meantime." };
    expect(await ask(() => lookAtSource("s1", id, ""))).toMatchObject({ ok: true }); expect(await ask(() => testSource("s1", { id, url_env: "", mapping: next }))).toMatchObject({ ok: true, check: { ok: true, mighty: false, user: READER } });
    expect(await ask(() => saveSource("s1", id, { name: "Our shop", url_env: "", mapping: next }))).toEqual({ ok: true, id }); expect((await listSources("s1"))[0]).toMatchObject({ name: "Our shop", address: `${READER}@db.example.com:5432${pathname}` });
    expect(await ask(() => saveSource("s1", id, { name: "Our shop", url_env: address(READER, "copy.example.com"), mapping: next }))).toEqual({ ok: true, id }); expect((await listSources("s1"))[0].address).toBe(`${READER}@copy.example.com:5432${pathname}`);
    const times = seen.opened.length; for (const work of [() => lookAtSource("s2", id, ""), () => testSource("s2", { id, url_env: "", mapping }), () => saveSource("s2", id, { name: "Mine", url_env: "", mapping })]) expect(await ask(work)).toEqual(gone);
    // Nor does a form without an address lead anywhere when nothing is stored yet.
    for (const work of [() => lookAtSource("s1", null, ""), () => testSource("s1", { url_env: " ", mapping }), () => saveSource("s1", null, { name: "x", url_env: "", mapping })]) expect(await ask(work)).toMatchObject({ ok: false, error: expect.stringMatching(/^Paste the address of your database\./) });
    expect(seen.opened).toHaveLength(times);
  });

  it("has it read when they want, pauses it, and takes it away with all it brought", async () => {
    const id = await connect(); await readSource(id);
    expect(await ask(() => syncNow("s1", id))).toEqual({ ok: true, events: 0, subscriptions: 0, leads: 0, skipped: false, later: true }); expect((await listSources("s1"))[0].doing).toBe("waiting");
    expect(await ask(() => toggleSource("s1", id, false))).toEqual({ ok: true }); expect((await listSources("s1"))[0].doing).toBe("paused"); expect(await ask(() => syncNow("s1", id))).toEqual({ ok: false, error: "This database is paused. Resume it to have it read again." });
    await ask(() => toggleSource("s1", id, true)); expect((await listSources("s1"))[0].doing).toBe("waiting");
    expect(await ask(() => deleteSource("s1", id, true))).toMatchObject({ ok: true, events: 20, accounts: 2 }); expect(await expectCounted(workspace)).toMatchObject({ events: 0, past: 0 });
  });

  it("hears that there is no room before filling in a form, and nobody knocks at the database for it", async () => {
    const trial = await workspaceIn("trial"), ann = await signedIn(await makeMember("ann@example.com", "admin", trial)); await makeSite("t1", { workspace_id: trial }); for (const name of ["One", "Two"]) await insert("sources", { site_id: "t1", name, url_env: "SOURCE_X_URL", mapping: "{}" });
    expect(await ask(() => lookAtSource("t1", null, address(READER)), ann)).toEqual({ ok: false, error: "During the trial a workspace has room for 2 databases. Choose a plan to add more." }); expect(seen.opened).toEqual([]);
  });

  it("hears as early that a database is connected already, whoever signs in to it", async () => {
    const id = await connect(), other = (await ask(() => saveSource("s1", null, { name: "Copy", url_env: address(READER, "copy.example.com"), mapping }))).id, times = seen.opened.length, twice = (name: string) => ({ ok: false, error: `This database is connected to this site already, as "${name}". Add to what is read there instead.` });
    expect(await ask(() => lookAtSource("s1", null, address(OWNER)))).toEqual(twice("Shop")); expect(await ask(() => lookAtSource("s1", other, address(OWNER)))).toEqual(twice("Shop")); expect(seen.opened).toHaveLength(times);
    // Its own address is no second one, and another site hears nothing of it.
    expect(await ask(() => lookAtSource("s1", id, address(OWNER)))).toMatchObject({ ok: true }); await makeSite("s2", { workspace_id: workspace }); expect(await ask(() => lookAtSource("s2", null, address(OWNER)))).toMatchObject({ ok: true });
  });

  it("tells Claude the same as the page about what is missing", async () => {
    // The month is full, and before that three rows of the year before found no room.
    await insert("usage", { workspace_id: workspace, day: inDays(0), events: 100_000_000 }); const id = await connect(); await insert("source_cursors", { source_id: id, stream: "orders", left_out: '{"days": {"2025-01-01": 3}}' });
    await readSource(id); const [{ doing, warnings }] = await listSources("s1"); expect([doing, warnings]).toEqual(["stopped", [expect.stringMatching(/^This workspace has taken in far more than its plan holds/), expect.stringMatching(/^orders: 3 rows are left out/)]]);
    expect(await reportByName("get_data_status")!.run((await siteById("s1"))!, {})).toEqual([{ name: "Shop", enabled: true, last_ok_at: null, last_error: null, warnings }]);
  });

  it("can name no setting of the server, and what came through one before stays as it is", async () => {
    process.env.SOURCE_SHOP_URL = process.env.TEST_DATABASE_URL;
    try {
      const { id } = await insert("sources", { site_id: "s1", name: "Old", url_env: "SOURCE_SHOP_URL", mapping });
      for (const work of [() => lookAtSource("s1", null, "SOURCE_SHOP_URL"), () => testSource("s1", { url_env: "SOURCE_SHOP_URL", mapping }), () => saveSource("s1", id, { name: "New", url_env: "SOURCE_SHOP_URL", mapping })]) expect(await ask(work)).toMatchObject({ ok: false, error: expect.stringMatching(/^Paste the address of your database\./) });
      expect(await ask(() => lookAtSource("s1", id, ""))).toEqual({ ok: false, error: "Paste the address of your database." }); expect(await ask(() => saveSource("s1", id, { name: "New", url_env: "", mapping }))).toMatchObject({ ok: false, error: expect.stringMatching(/^This database is connected through a setting of this server/) });
      expect(await sql("select name, url_env, address_enc from frondsight.sources")).toEqual([{ name: "Old", url_env: "SOURCE_SHOP_URL", address_enc: null }]); expect(seen.opened).toEqual([]);
    } finally { delete process.env.SOURCE_SHOP_URL; }
  });
});
