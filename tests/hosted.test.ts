import { connect, createServer, type AddressInfo, type Server } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { register } from "../instrumentation.ts";
import { resetLink } from "../lib/accounts/links.ts";
import { setPassword } from "../lib/auth/password.ts";
import { checkEmail, mailKey } from "../lib/auth/rules.ts";
import { migrate, pool, tx } from "../lib/core/db.ts";
import { hosted } from "../lib/core/env.ts";
import { makeIndexes } from "../lib/core/indexes.ts";
import { migrations } from "../lib/core/migrations.ts";
import { startScheduler } from "../lib/core/scheduler.ts";
import { sha256 } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { checkStart, WrongSettings } from "../lib/core/start.ts";
import { Limiter, limitKey, limits, warnFull } from "../lib/ingest/ratelimit.ts";
import { billingReady, billingSettings, hostedProblems, operator, outgoingIp, ownSite, signupOpen, signupReady, supportEmail } from "../lib/operator.ts";
import { tellOperator } from "../lib/operator-notes.ts";
import { countUsage, written } from "../lib/usage/meter.ts";
import { roomFor } from "../lib/workspace/caps.ts";
import { standing } from "../lib/workspace/standing.ts";

vi.mock("../lib/core/scheduler.ts", () => ({ startScheduler: vi.fn() }));

let off = () => {};
beforeEach(async () => { await reset(); vi.mocked(startScheduler).mockClear(); });
afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); });
afterAll(stop);
/** A hosted install that lacks nothing but what `over` changes. */
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };

describe("HOSTED", () => {
  it("is on or off, and a typing mistake counts as on", () => {
    const says = (word?: string) => { service({ HOSTED: word }); return hosted(); };
    for (const word of ["on", "true", "yes", "1", " On "]) expect(says(word), word).toBe(true);
    for (const word of [undefined, "", " ", "off", "false", "no", "0", "OFF"]) expect(says(word), word).toBe(false);
    for (const word of ["ture", "onn", "hosted"]) expect(says(word), word).toBe(true);
  });
});

describe("who runs the service", () => {
  it("is read as it was written, and none means that there is nothing to name", () => {
    service({ OPERATOR_NAME: " Acme AB ", OPERATOR_VAT: "None", DATA_REGION: "none", SUPPORT_EMAIL: "Help@Example.com", BACKUP_DAYS: "35", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers; Example Mail Inc. | United States | Email | EU-US Data Privacy Framework;" });
    expect(operator()).toEqual({
      name: "Acme AB", address: "Example Street 1, 111 22 Stockholm, Sweden", number: "556000-0000, Swedish Companies Registration Office", vat: undefined, law: "Sweden", email: "help@example.com", region: undefined, backupDays: 35,
      subprocessors: [{ name: "Example Hosting GmbH", country: "Germany", purpose: "Servers" }, { name: "Example Mail Inc.", country: "United States", purpose: "Email", basis: "EU-US Data Privacy Framework" }],
    });
    service({ SUBPROCESSORS: "none" }); expect(operator()?.subprocessors).toEqual([]);
  });
  it("is nobody as long as a part is missing or makes no sense", () => {
    for (const name of ["OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_VAT", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BACKUP_DAYS"]) {
      for (const value of [undefined, "", "  "]) { service({ [name]: value }); expect(operator(), name).toBeNull(); expect(hostedProblems(), name).toEqual([expect.stringContaining(`Set ${name} to `)]); expect(signupOpen()).toBe(false); }
    }
    for (const [name, value] of [["OPERATOR_NAME", "none"], ["OPERATOR_ADDRESS", "none"], ["OPERATOR_LAW", "none"], ["SUPPORT_EMAIL", "none"], ["SUPPORT_EMAIL", "a@example.com, b@example.com"], ["BACKUP_DAYS", "none"], ["BACKUP_DAYS", "five weeks"], ["BACKUP_DAYS", "-1"], ["SUBPROCESSORS", "Example Hosting GmbH"], ["SUBPROCESSORS", "A | B | C; D | E"], ["SUBPROCESSORS", "A | | C"]] as const) {
      service({ [name]: value }); expect(operator(), value).toBeNull(); expect(hostedProblems(), value).toEqual([expect.stringContaining(name)]);
    }
    // What customers write to is known all the same, so a page can still name it.
    service({ OPERATOR_NAME: undefined }); expect(supportEmail()).toBe("support@example.com");
  });
});

describe("what is missing before strangers can sign up", () => {
  it("is nothing on a complete install, and nothing on one's own", () => {
    service(); expect([hostedProblems(), signupOpen()]).toEqual([[], true]);
    service({ HOSTED: undefined }); expect([hostedProblems(), signupOpen(), operator(), supportEmail(), billingReady()]).toEqual([[], false, null, undefined, false]);
  });
  it("is nothing either when the operator keeps strangers out, and then a link still works", () => {
    const door = (SIGNUP?: string, over = {}) => { service({ SIGNUP, ...over }); return [signupReady(), signupOpen()]; };
    for (const word of [undefined, "", " ", "on", " ON "]) expect(door(word), word).toEqual([true, true]);
    for (const word of ["off", " Off "]) { expect(door(word), word).toEqual([true, false]); expect(hostedProblems()).toEqual([]); }
    expect(door("maybe")).toEqual([false, false]); expect(door("on", { SMTP_URL: undefined })).toEqual([false, false]); expect(door("on", { HOSTED: undefined })).toEqual([false, false]);
  });
  it("is said in one sentence for each setting", () => {
    const cases: [over: Record<string, string | undefined>, names: string][] = [
      [{ PUBLIC_URL: undefined }, "Set PUBLIC_URL"], [{ PUBLIC_URL: "http://stats.example.com" }, "PUBLIC_URL has to start with https://"], [{ PUBLIC_URL: "http://localhost.example.com" }, "https://"],
      [{ APP_SECRET: undefined }, "APP_SECRET"], [{ APP_SECRET: "too short" }, "APP_SECRET"], [{ SMTP_URL: undefined }, "SMTP_URL"], [{ MAIL_FROM: " " }, "MAIL_FROM"],
      [{ BILLING_STRIPE_KEY: undefined }, "BILLING_STRIPE_KEY"], [{ BILLING_STRIPE_KEY: "pk_live_x" }, "BILLING_STRIPE_KEY"], [{ BILLING_STRIPE_WEBHOOK_SECRET: undefined }, "BILLING_STRIPE_WEBHOOK_SECRET"], [{ BILLING_STRIPE_WEBHOOK_SECRET: "sk_test_x" }, "BILLING_STRIPE_WEBHOOK_SECRET"], [{ BILLING_TAX: "vat" }, "BILLING_TAX"], [{ SIGNUP: "maybe" }, "SIGNUP has to be on or off."],
      [{ SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers; Example Mail Inc. | United States | Email; Example Files Ltd | Ireland and Canada | Backups" }, "SUBPROCESSORS needs a fourth part for Example Mail Inc. (United States) and Example Files Ltd (Ireland and Canada): "],
    ];
    for (const [over, names] of cases) { service(over); expect(hostedProblems(), JSON.stringify(over)).toEqual([expect.stringContaining(names)]); }
    for (const url of ["http://localhost:3000", "http://127.0.0.1:4010", "http://shop.localhost", "https://stats.example.com/", "stats.example.com"]) { service({ PUBLIC_URL: url }); expect(hostedProblems(), url).toEqual([]); }
    for (const country of ["Germany", "the Netherlands", "czech republic", "Finland, Sweden", "Ireland and Norway", "EU", "United States | Email | EU-US Data Privacy Framework; Example Hosting GmbH | Iceland"]) { service({ SUBPROCESSORS: `Example Mail Inc. | ${country} | Email` }); expect(hostedProblems(), country).toEqual([]); }
    service(Object.fromEntries(Object.keys(process.env).filter(name => /^(OPERATOR_|BILLING_)|^(SUPPORT_EMAIL|DATA_REGION|SUBPROCESSORS|BACKUP_DAYS|PUBLIC_URL|SMTP_URL|MAIL_FROM)$/.test(name)).map(name => [name, undefined])));
    expect(hostedProblems().map(text => /[A-Z]+_[A-Z_]+|SUBPROCESSORS/.exec(text)![0])).toEqual(["PUBLIC_URL", "SMTP_URL", "OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_VAT", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BACKUP_DAYS", "BILLING_STRIPE_KEY"]);
  });
  it("has plans with a key and its webhook, and none with the word none", () => {
    service(); expect(billingReady()).toBe(true); expect(billingSettings()).toEqual({ key: "sk_test_fake", webhookSecret: "whsec_fake", tax: "managed", address: "http://127.0.0.1:1" });
    service({ BILLING_STRIPE_KEY: "none", BILLING_STRIPE_WEBHOOK_SECRET: undefined, BILLING_STRIPE_ADDRESS: undefined, BILLING_TAX: "Off" }); expect([billingReady(), signupOpen()]).toEqual([false, true]); expect(billingSettings()).toEqual({ key: undefined, webhookSecret: undefined, tax: "off", address: "https://api.stripe.com" });
    service({ BILLING_STRIPE_WEBHOOK_SECRET: undefined }); expect(billingReady()).toBe(false);
    service({ OUTGOING_IP: "203.0.113.10", OWN_SITE: "none" }); expect([outgoingIp(), ownSite()]).toEqual(["203.0.113.10", undefined]);
  });
});

describe("the start", () => {
  const kept = async () => (await sql("select relpersistence as kept from pg_class where oid = 'frondsight.daily_salts'::regclass"))[0].kept;
  it("stops an install of one's own that would show several customers to each other", async () => {
    await checkStart(); await insert("workspaces", { name: "One" }); await checkStart();
    await insert("workspaces", { name: "Two" }); await expect(checkStart()).rejects.toThrow(WrongSettings); await expect(checkStart()).rejects.toThrow(/Set HOSTED=on/);
    service(); await checkStart();
    service({ HOSTED: "ture" }); await expect(checkStart()).rejects.toThrow('HOSTED is "ture", which is neither on nor off.');
  });
  it("keeps the salts of visitors out of every backup of a service, and changes nothing on an install of one's own", async () => {
    await sql("alter table frondsight.daily_salts set logged"); await sql("insert into frondsight.daily_salts (day, salt) values ('2026-12-22', 'x')");
    try {
      await checkStart(); expect(await kept()).toBe("p");
      service(); await checkStart(); expect(await kept()).toBe("u"); await checkStart();
      expect(await sql("select salt from frondsight.daily_salts")).toEqual([{ salt: "x" }]);
    } finally { await sql("alter table frondsight.daily_salts set logged"); }
  });

  describe("of the app", () => {
    const direct = process.env.DATABASE_URL!, world = globalThis as unknown as Record<string, unknown>, POOL = ["__frondsightPool", "__frondsightReady", "__frondsightAddress", "__frondsightPooler"];
    let mine: unknown[], runtime: string | undefined, door: Server | undefined;
    const texts = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(call => call.join(" "));
    const indexes = async () => (await sql("select 1 from pg_indexes where schemaname = 'frondsight' and indexname like 'events_paid%'")).length;
    const listen = (server: Server, port = 0) => new Promise<number>(resolve => server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
    beforeEach(() => {
      // A process that has not asked its database for anything yet. What waits two seconds for the next try waits only a moment.
      mine = POOL.map(name => world[name]); for (const name of POOL) delete world[name];
      runtime = process.env.NEXT_RUNTIME; process.env.NEXT_RUNTIME = "nodejs";
      const real = setTimeout; vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => real(run, ms === 2_000 ? 30 : ms, ...rest)) as typeof setTimeout);
    });
    afterEach(async () => {
      await (world.__frondsightPool as { end(): Promise<void> } | undefined)?.end(); door?.close(); door = undefined;
      POOL.forEach((name, i) => { if (mine[i] === undefined) delete world[name]; else world[name] = mine[i]; });
      if (runtime === undefined) delete process.env.NEXT_RUNTIME; else process.env.NEXT_RUNTIME = runtime;
      process.env.DATABASE_URL = direct;
    });

    it("waits for a database that is later than the app, and begins the background work after it", async () => {
      const nobody = createServer(), port = await listen(nobody), address = new URL(direct), to = { port: Number(address.port || 5432), host: address.hostname }; await new Promise(resolve => nobody.close(resolve));
      address.hostname = "127.0.0.1"; address.port = String(port); process.env.DATABASE_URL = address.href;
      const failed = vi.spyOn(console, "error").mockImplementation(() => {}), said = vi.spyOn(console, "log").mockImplementation(() => {}), exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
      // The app does not wait, so it can answer that it is not ready.
      const started = performance.now(); await register(); expect(performance.now() - started).toBeLessThan(1_000);
      await vi.waitFor(() => expect(failed).toHaveBeenCalled(), { timeout: 10_000 }); await new Promise(resolve => setTimeout(resolve, 200));
      // Several tries by now, and one line.
      expect(texts(failed)).toEqual([expect.stringMatching(/^\[frondsight\] database not ready: Nothing answers at the address in DATABASE_URL/)]); expect(startScheduler).not.toHaveBeenCalled();
      door = createServer(client => { const database = connect(to).on("error", () => client.destroy()); client.on("error", () => database.destroy()).pipe(database).pipe(client); }); await listen(door, port);
      await vi.waitFor(() => expect(startScheduler).toHaveBeenCalledOnce(), { timeout: 10_000 });
      expect(texts(said)).toEqual(["[frondsight] database ready"]); expect(texts(failed)).toHaveLength(1); expect(exit).not.toHaveBeenCalled();
    });
    it("answers while its database takes its time", async () => {
      vi.spyOn(console, "log").mockImplementation(() => {}); let open = () => {}; const opened = new Promise<void>(resolve => { open = resolve; }), address = new URL(direct), to = { port: Number(address.port || 5432), host: address.hostname };
      door = createServer(client => { client.on("error", () => {}); void opened.then(() => { const database = connect(to).on("error", () => client.destroy()); client.pipe(database).pipe(client); }); });
      address.hostname = "127.0.0.1"; address.port = String(await listen(door)); process.env.DATABASE_URL = address.href;
      const started = performance.now(); await register(); expect(performance.now() - started).toBeLessThan(1_000); expect(startScheduler).not.toHaveBeenCalled();
      open(); await vi.waitFor(() => expect(startScheduler).toHaveBeenCalledOnce(), { timeout: 10_000 });
    });
    describe("where the host puts it to sleep after each answer", () => {
      beforeEach(() => { process.env.VERCEL = "1"; }); afterEach(() => { delete process.env.VERCEL; });
      it("lets the first request wait until it is through, and begins nothing that goes on by itself", async () => {
        const said = vi.spyOn(console, "log").mockImplementation(() => {}), made = await indexes();
        service(); await sql("drop index frondsight.events_paid_account"); await (world.__frondsightPool as { end(): Promise<void> }).end(); for (const name of POOL) delete world[name];
        const mail = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
          await register(); expect(texts(said)).toEqual(["[frondsight] database ready"]);
          await new Promise(resolve => setTimeout(resolve, 300)); expect(startScheduler).not.toHaveBeenCalled(); expect(await indexes()).toBe(made - 1); expect(mail).not.toHaveBeenCalled(); expect(texts(said)).toHaveLength(1);
        } finally { await makeIndexes(); } expect(await indexes()).toBe(made);
      });
      it("lets nobody wait for a database that does not answer, and still looks at it as soon as it does", async () => {
        const nobody = createServer(), port = await listen(nobody), address = new URL(direct), to = { port: Number(address.port || 5432), host: address.hostname }; await new Promise(resolve => nobody.close(resolve));
        await insert("workspaces", { name: "One" }); await insert("workspaces", { name: "Two" }); await (world.__frondsightPool as { end(): Promise<void> }).end(); for (const name of POOL) delete world[name];
        address.hostname = "127.0.0.1"; address.port = String(port); process.env.DATABASE_URL = address.href;
        const failed = vi.spyOn(console, "error").mockImplementation(() => {}), exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never), started = performance.now();
        await register(); expect(performance.now() - started).toBeLessThan(2_000); expect(texts(failed)).toEqual([expect.stringContaining("Nothing answers at the address in DATABASE_URL")]); expect(exit).not.toHaveBeenCalled();
        door = createServer(client => { const database = connect(to).on("error", () => client.destroy()); client.on("error", () => database.destroy()).pipe(database).pipe(client); }); await listen(door, port);
        await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1), { timeout: 10_000 }); expect(texts(failed)[1]).toMatch(/^\[frondsight\] This database holds several workspaces, but HOSTED is not on\./);
      });
      it("ends over settings that do not fit, before anybody is served", async () => {
        const failed = vi.spyOn(console, "error").mockImplementation(() => {}), exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
        await insert("workspaces", { name: "One" }); await insert("workspaces", { name: "Two" });
        await register(); expect(exit.mock.calls).toEqual([[1]]); expect(texts(failed)).toEqual([expect.stringMatching(/^\[frondsight\] This database holds several workspaces, but HOSTED is not on\./)]);
      });
    });
    it("ends over settings that do not fit, before anybody is served", async () => {
      const failed = vi.spyOn(console, "error").mockImplementation(() => {}), exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
      service({ HOSTED: "ture" }); await register(); expect(exit.mock.calls).toEqual([[1]]);
      expect(texts(failed)).toEqual([expect.stringContaining('[frondsight] HOSTED is "ture", which is neither on nor off.')]); expect(world.__frondsightPool).toBeUndefined();
      service({ HOSTED: "off" }); await insert("workspaces", { name: "One" }); await insert("workspaces", { name: "Two" });
      await register(); await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(2), { timeout: 10_000 }); expect(texts(failed)[1]).toMatch(/^\[frondsight\] This database holds several workspaces, but HOSTED is not on\./);
      expect(startScheduler).not.toHaveBeenCalled();
    });
    it("says what is missing before strangers can sign up, and that no mail goes out", async () => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "log").mockImplementation(() => {});
      service({ OPERATOR_NAME: undefined, BACKUP_DAYS: undefined }); await register();
      await vi.waitFor(() => { expect(startScheduler).toHaveBeenCalledOnce(); expect(warned).toHaveBeenCalledTimes(3); }, { timeout: 10_000 });
      expect(texts(warned)).toEqual([expect.stringMatching(/^\[frondsight\] nobody can sign up yet: Set OPERATOR_NAME/), expect.stringMatching(/^\[frondsight\] nobody can sign up yet: Set BACKUP_DAYS/), expect.stringMatching(/^\[frondsight\] the mail server does not answer as it should, so no mail goes out: .*ECONNREFUSED/)]);
      // An install of one's own hears about none of it, whatever its settings are.
      service({ HOSTED: undefined, OPERATOR_NAME: undefined }); await register(); await vi.waitFor(() => expect(startScheduler).toHaveBeenCalledTimes(2), { timeout: 10_000 }); expect(warned).toHaveBeenCalledTimes(3);
    });
  });
});

describe("the database", () => {
  it("does not repeat a customer's row in an error of a service", async () => {
    const fail = async (work: Promise<unknown>) => work.then(() => undefined, error => ({ code: error.code, detail: error.detail, where: error.where })), broken = `{"card": 4242 x}`;
    const both = async () => [await fail(sql("select $1::text::json", [broken])), await fail(tx(db => db.query("select $1::text::json", [broken])))];
    for (const error of await both()) { expect(error!.where).toContain("4242"); expect(error!.detail).toBeTruthy(); }
    service(); for (const error of await both()) expect(error).toEqual({ code: "22P02", detail: undefined, where: undefined });
  });
  it("runs a migration again that Postgres stopped over a deadlock, and gives up over anything else", async () => {
    // A number that was taken from a sequence stays taken when the rest is rolled back.
    await sql("create sequence frondsight.tries"); const tries = async () => (await sql("select last_value as n from frondsight.tries"))[0].n;
    const failing = (code: string) => `do $$ begin if nextval('frondsight.tries') < 3 then raise exception using errcode = '${code}', message = 'stopped'; end if; end $$`;
    migrations.push({ id: "test_stopped", sql: failing("40P01") });
    try {
      await migrate(); expect(await tries()).toBe(3); expect(await sql("select id from frondsight.migrations where id = 'test_stopped'")).toHaveLength(1);
      await sql("delete from frondsight.migrations where id = 'test_stopped'"); await sql("alter sequence frondsight.tries restart"); migrations.at(-1)!.sql = failing("P0001");
      await expect(migrate()).rejects.toThrow("stopped"); expect(await tries()).toBe(1);
    } finally { migrations.pop(); await sql("drop sequence frondsight.tries"); await sql("delete from frondsight.migrations where id = 'test_stopped'"); }
  });
  it("writes into none of the tables of a service on an install of one's own", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const site = await makeSite(), jo = await makeMember(), now = new Date();
    await tellOperator("disk", "The disk is full."); expect(await resetLink(jo.email)).toBeUndefined(); countUsage(site.workspace_id, now, { events: 1 }); await written(); await roomFor("sites", site.workspace_id); await standing(site.workspace_id, true); await setPassword(jo.id, "another long password");
    const made = [...migrations.find(item => item.id === "011_workspaces")!.sql.matchAll(/create table frondsight\.(\w+)/g)].map(match => match[1]), full: string[] = [];
    for (const table of made) if ((await sql(`select 1 from frondsight.${table} limit 1`)).length) full.push(table);
    expect(made.length).toBeGreaterThan(10); expect(full).toEqual(["workspaces", "workspace_members"]);
  });
});

describe("limits", () => {
  it("are the ones of the contract, each with the time it takes to get one more", () => {
    const HOUR = 60, DAY = 1_440, table: Partial<Record<keyof typeof limits, [many: number, minutes: number, burst: number]>> = {
      overPlan: [20, 1, 100], pages: [1_000, 1, 1_000], signupAddress: [5, 1, 10], mailTo: [10, DAY, 5], mailAll: [600, HOUR, 600], link: [20, 1, 40], workspaces: [5, DAY, 5],
      invite: [50, DAY, 50], inviteTrial: [10, DAY, 10], connect: [10, 1, 20], checkout: [20, DAY, 10], download: [60, HOUR, 30], alertMail: [500, DAY, 500], hooks: [2_000, DAY, 2_000], siteHits: [6_000, 1, 12_000],
    };
    for (const [name, [many, minutes, burst]] of Object.entries(table)) {
      const limiter = limits[name as keyof typeof limits], one = (minutes / many) * 60_000, taken = (now: number) => { let n = 0; while (limiter.allow("k", 1, now)) n++; return n; };
      expect([taken(0), taken(0.9 * one), taken(1.05 * one)], name).toEqual([burst, 0, 1]);
    }
  });
  it("count by workspace on a service, so fifty sites do not bring fifty times as much", () => {
    const site = { id: "s1", workspace_id: "w1" }; expect(limitKey(site)).toBe("s1"); service(); expect(limitKey(site)).toBe("w1");
  });
  it("let more apps register on a service", () => {
    const taken = () => { let n = 0; while (limits.registerAll.allow("all", 1, 0)) n++; return n; };
    expect(taken()).toBe(300); service(); expect(taken()).toBe(1_000);
  });
  it("forget whoever came longest ago, and are the same ones for pages and for the API", async () => {
    const limiter = new Limiter(1, 1); for (let i = 0; i < 20_000; i++) limiter.allow(`k${i}`, 1, 0);
    expect(limiter.allow("k0", 1, 0)).toBe(false); limiter.allow("new", 1, 0);
    // k0 was there a moment ago, so k1 made room.
    expect([limiter.allow("k0", 1, 0), limiter.allow("k1", 1, 0)]).toEqual([false, true]);
    vi.resetModules(); const other = await import("../lib/ingest/ratelimit.ts"); expect(other.Limiter).not.toBe(Limiter); expect(other.limits).toBe(limits);
  });
  it("say once in ten minutes that a site is full", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {}), now = Date.now();
    warnFull("a", now); warnFull("a", now + 599_000); expect(warned).toHaveBeenCalledTimes(1); warnFull("a", now + 601_000); expect(warned).toHaveBeenCalledTimes(2);
    // When there are too many to remember, the one that was told longest ago makes room, and not the one that came first.
    for (let i = 0; i < 999; i++) warnFull(`b${i}`, now + 602_000); warnFull("a", now + 1_202_000); warnFull("one more", now + 1_202_000); expect(warned).toHaveBeenCalledTimes(1_003);
    warnFull("a", now + 1_203_000); expect(warned).toHaveBeenCalledTimes(1_003);
  });
});

describe("addresses of people", () => {
  it("are one plain address, or refused", () => {
    for (const email of ["jo@example.com", " Jo+Test@Example.co.uk ", "o'hara@example.com", "jö@exämple.se", "a@b.c"]) expect(checkEmail(email)).toBe(email.trim().toLowerCase());
    // The signs that nobody sees go, and those that begin a new line stay, so such an address is still refused.
    for (const email of ["jo@example.co\0m", "\u202aJo\u200b@exam\u00adple.com\u202c "]) expect(checkEmail(email)).toBe("jo@example.com");
    for (const email of ["", "jo", "jo@example", "jo@@example.com", "a@example.com,b@example.com", "Jo <jo@example.com>", "jo@example.com\nBcc: x@example.com", "jo(x)@example.com", '"jo"@example.com', "jo@[127.0.0.1]", "jo@example.com.", "group:jo@example.com;", `${"x".repeat(200)}@example.com`, null, undefined, {}, ["a", "b"]]) expect(() => checkEmail(email), String(email)).toThrow("Write a complete email address.");
  });
  it("have one key for a mailbox, whatever stands after a plus", () => {
    expect(["Jo+a@Example.com", "jo+b+c@example.com", "jo@example.com", "joe@example.com", "+x@example.com"].map(mailKey)).toEqual(["jo@example.com", "jo@example.com", "jo@example.com", "joe@example.com", "@example.com"]);
  });
  it("get a link for a new password, of which only the hash is kept", async () => {
    service(); const jo = await makeMember("jo@example.com"), link = (await resetLink(" Jo@Example.com "))!, token = /^https:\/\/stats\.example\.com\/reset\?token=([\w-]{43})$/.exec(link)![1];
    const [row] = await sql("select * from frondsight.mail_links"); expect(row).toMatchObject({ kind: "reset", email: "jo@example.com", member_id: jo.id, token_hash: sha256(token) });
    expect(Math.round((row.expires_at.getTime() - Date.now()) / 60_000)).toBe(60); expect(JSON.stringify(row)).not.toContain(token);
    expect(await resetLink("nobody@example.com")).toBeUndefined(); expect(await sql("select 1 from frondsight.mail_links")).toHaveLength(1);
    // A new password voids it, also within a transaction of somebody else that comes to nothing.
    await tx(async db => { await setPassword(jo.id, "another long password", db); throw new Error("no"); }).catch(() => {}); expect(await sql("select 1 from frondsight.mail_links")).toHaveLength(1);
    expect(await setPassword(jo.id, "another long password")).toMatchObject({ email: "jo@example.com", session_epoch: jo.session_epoch + 1 }); expect(await sql("select 1 from frondsight.mail_links")).toHaveLength(0);
  });
});

describe("a site", () => {
  it("has the guard for visitors' data switched on when it is a customer's", async () => {
    const own = await makeSite("s1", { privacy_guard: false }); expect(own.privacy_guard).toBe(false);
    service(); expect((await siteById("s1"))!.privacy_guard).toBe(true);
  });
  it("is asked for with anything at all, and only a real id finds one", async () => {
    await makeSite(); for (const id of ["", "s2", "S1", "s1'--"]) expect(await siteById(id)).toBeUndefined();
    const asked = vi.spyOn(pool(), "query");
    // What cannot be an id costs no question and is not remembered, and one that is not there costs a single question.
    for (const id of ["x".repeat(81), "x".repeat(100_000), "s1\0", undefined, null, 7, {}, ["s1"]]) expect(await siteById(id as string)).toBeUndefined();
    await siteById("s2"); expect(asked).not.toHaveBeenCalled(); await siteById("s3"); await siteById("s3"); expect(asked).toHaveBeenCalledOnce();
  });
  it("goes with its workspace from one moment to the next", async () => {
    service(); const id = await workspaceIn("active"); await makeSite("s1", { workspace_id: id }); await sql("update frondsight.workspaces set closed_at = now() where id = $1", [id]); expect(await siteById("s1", true)).toBeUndefined();
  });
});
