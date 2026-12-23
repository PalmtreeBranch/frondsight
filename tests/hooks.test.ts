import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fill, type Values } from "../lib/alerts/fill.ts";
import type { Outside } from "../lib/core/outside.ts";
import { addHook, changeHook, hostOf, listHooks, removeHook, renewSecret, sendToHook, testHook, type By, type Delivery } from "../lib/hooks/hooks.ts";
import { readHook, sendChat } from "../lib/hooks/send.ts";
import { slackBody, teamsBody, discordBody, ownBody, type Note } from "../lib/hooks/shapes.ts";
import { openChats, type Channel } from "./chat-services.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, before: () => void;
beforeAll(async () => { before = hostedOn(); chats = await openChats(); });
beforeEach(async () => { await reset(); holder.__frondsightOutside = { instead: chats.instead }; vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); before(); await stop(); });

const failed = (work: Promise<unknown>) => work.then(() => "it worked", thrown => (thrown as Error).message);
const error = (work: () => unknown) => { try { work(); } catch (thrown) { return (thrown as Error).message; } return "it worked"; };
const say = (status: number, body = "", headers: Record<string, string> = {}): Channel["answer"] => (response => { response.writeHead(status, headers).end(body); });
const note = (over: Partial<Note> = {}): Note => ({ subject: "A payment came in", intro: "Growth, EUR 49.00", lines: [], ...over });
const what = (over: Partial<Delivery> = {}): Delivery => ({ id: "msg_1", type: "alert.payment", at: new Date("2026-12-23T12:00:00Z"), about: { account: "acct_7", amount: 49, currency: "EUR" }, ...over });
const HOME = "https://stats.example.com/s1";
const stored = async (id: string) => (await sql("select * from frondsight.hooks where id = $1", [id]))[0];
/** A site, an admin, and addresses that took their test. */
async function set(...channels: Channel[]) {
  const site = await makeSite("s1", { name: "Shop" }), member = await makeMember("jo@example.com", "admin", site.workspace_id), by: By = { id: member.id, admin: true }, hooks = [];
  for (const channel of channels) { const { hook, secret } = await addHook("s1", by, { address: channel.url }); channel.secret = secret; expect(await testHook(site, hook.id)).toMatchObject({ ok: true }); channel.seen.length = 0; channel.came.length = 0; hooks.push(hook); }
  return { site, by, hooks };
}
let nth = 0;
const own = () => chats.channel(`https://hooks.example.com/${++nth}/in?key=k${nth}`);

const nasty = ["*bold* _it_ ~no~ `code` ||spoiler||", "<!channel> <!here> <@U123> <https://evil.example|click>", "@everyone @here <@&1> <@1> <t:1> <:x:1>", "[click](https://evil.example)", "https://evil.example/x", "evil.example", "<b>big</b> &lt; &amp;", "# big", "> quote", "- one", "1. one", "{{DATE(2026-12-23,SHORT)}}", "a\\", "]( [x]"];

describe("one message in each chat", () => {
  it("says the same everywhere, and leads where ours lead", async () => {
    const whole = note({ intro: "Two things.", lines: [{ text: "acct_7, since Monday", url: `${HOME}/accounts/acct_7` }, { text: "Without a link" }], footer: "And 3 more.", link: { label: "See every account", url: `${HOME}/alerts/1` } });
    for (const channel of [chats.slack(), chats.discord(), chats.teams()]) {
      expect(await sendChat(channel.url, whole), channel.url).toMatchObject({ state: "sent" });
      const { text, links, signs } = channel.seen[0];
      expect(text.replace(/^• /gm, ""), channel.url).toBe("A payment came in\nTwo things.\nacct_7, since Monday\nWithout a link\nAnd 3 more.\nSee every account");
      expect([links, signs]).toEqual([[`${HOME}/accounts/acct_7`, `${HOME}/alerts/1`], []]);
    }
  });
  it("shows what a stranger wrote as letters, wherever it stands", async () => {
    for (const channel of [chats.slack(), chats.discord(), chats.teams()]) for (const name of nasty) {
      const values: Values = { campaign: name, link: `${HOME}/x` };
      for (const one of [note({ subject: name, intro: name, lines: [{ text: name, url: `${HOME}/a(b)c` }, { text: name }], footer: name }), note({ subject: name, body: fill("By {{campaign}}\n{{campaign}}\n{{link}}", values) })]) {
        channel.seen.length = 0;
        expect(await sendChat(channel.url, one), name).toMatchObject({ state: "sent" });
        const { text, links, signs } = channel.seen[0], times = one.body ? 3 : 5;
        expect(signs, `${channel.url} ${name}`).toEqual([]);
        // The words of a link lose square brackets in Discord, which would end it.
        expect(text.split(name).length - 1 + (channel.url.includes("discord") && /[[\]]/.test(name) && !one.body ? 1 : 0), `${channel.url} ${name}`).toBe(times);
        expect(links.map(link => decodeURIComponent(link))).toEqual([one.body ? `${HOME}/x` : `${HOME}/a(b)c`]);
      }
    }
  });
  it("says so without pinging anybody, also in the plainest shape", async () => {
    for (const channel of [chats.slack("p"), chats.discord("p")]) {
      channel.answer = (response, nth) => { if (nth === 1) response.writeHead(400).end("invalid_blocks"); };
      expect(await sendChat(channel.url, note({ subject: "<!channel> @everyone", lines: [{ text: "*a*", url: HOME }], link: { label: "Open", url: HOME } }))).toMatchObject({ state: "sent" });
      expect(channel.came).toHaveLength(2);
      expect(channel.seen[0].signs).toEqual([]);
      expect(channel.seen[0].text).toContain("<!channel> @everyone\nGrowth, EUR 49.00\n• *a*");
      expect(vi.mocked(console.warn).mock.lastCall![0]).toContain("took a message only as plain text: 400 invalid_blocks");
    }
  });
  it("stays within what each of them takes, and drops whole lines", async () => {
    const lines = Array.from({ length: 300 }, (_, i) => ({ text: `acct_${i} *${"x".repeat(60)}*`, url: `${HOME}/accounts/${i}` })), long = "\u{1f600}*".repeat(3_000);
    for (const channel of [chats.slack(), chats.discord(), chats.teams()]) for (const one of [note({ lines }), note({ intro: long }), note({ body: fill("{{campaign}}".repeat(100), { campaign: long }), lines }), note({ subject: long })]) {
      channel.seen.length = channel.came.length = 0;
      expect(await sendChat(channel.url, one)).toMatchObject({ state: "sent" });
      expect(channel.came).toHaveLength(1);
      expect(channel.seen[0].text.isWellFormed()).toBe(true);
      if (one.lines.length) { const { links, text } = channel.seen[0]; expect(text).toContain(`${300 - links.length} more did not fit here.`); expect(links).toEqual(lines.slice(0, links.length).map(line => line.url)); }
    }
  });
  it("is not held up by a name of any length", async () => {
    const huge = "x.@\u{1f600}".repeat(500_000), one = note({ subject: huge, intro: huge, footer: huge, lines: [{ text: huge, url: `${HOME}/${"x".repeat(5_000)}` }, { text: "" }, { text: "the next one" }], link: { label: huge, url: HOME } }), started = performance.now();
    for (const channel of [chats.slack(), chats.discord(), chats.teams()]) { expect(await sendChat(channel.url, one)).toMatchObject({ state: "sent" }); expect([channel.came.length, channel.seen[0].text.isWellFormed(), channel.seen[0].links]).toEqual([1, true, [HOME]]); }
    const body = ownBody({ type: "a.b", at: new Date(), site: { id: "s1", name: "x" } }, one), { shortened, message } = JSON.parse(body).data;
    expect([Buffer.byteLength(body) <= 20_000, shortened, message.lines.length, message.lines[0].url, message.lines[1]?.text]).toEqual([true, undefined, 2, undefined, "the next one"]);
    // Letters of two halves, none of them cut in the middle.
    expect(JSON.parse(ownBody({ type: "a.b", at: new Date(), site: { id: "s1", name: "x" } }, note({ subject: "\u{1f600}".repeat(201) }))).data.message.subject).toBe(`${"\u{1f600}".repeat(199)}…`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
  it("goes also when there is hardly anything to say", async () => {
    for (const channel of [chats.slack(), chats.discord(), chats.teams()]) for (const one of [{ subject: "", intro: "", lines: [] }, { subject: "Only this", intro: "", lines: [{ text: "" }], body: [] }]) expect(await sendChat(channel.url, one)).toMatchObject({ state: "sent" });
  });
});

describe("what a chat answers", () => {
  const all = () => [chats.slack(), chats.discord(), chats.teams()];
  it("can be to come back later", async () => {
    for (const channel of all()) {
      channel.answer = say(429, "", { "retry-after": "120" });
      expect(await sendChat(channel.url, note())).toMatchObject({ state: "later", status: 429, wait: 120_000 });
      channel.answer = say(503, "<html>down</html>");
      expect(await sendChat(channel.url, note())).toMatchObject({ state: "later", status: 503, wait: 60_000 });
      channel.answer = response => response.destroy();
      expect(await sendChat(channel.url, note())).toMatchObject({ state: "later" });
    }
    const discord = chats.discord("b");
    discord.answer = say(429, JSON.stringify({ message: "You are being rate limited.", retry_after: 90.5, global: false }));
    expect(await sendChat(discord.url, note())).toEqual({ state: "later", status: 429, why: "Discord is busy (429).", wait: 90_500 });
  });
  it("can be that the webhook is gone, and then the way to a new one stands there", async () => {
    for (const [channel, status, body] of [[chats.slack(), 404, "no_service"], [chats.slack(), 403, "invalid_token"], [chats.slack(), 410, "channel_is_archived"], [chats.discord(), 404, '{"message":"Unknown Webhook","code":10015}'], [chats.discord(), 401, '{"code":50027}'], [chats.teams(), 404, '{"error":{"code":"WorkflowNotFound"}}']] as const) {
      channel.answer = say(status, body);
      const sent = await sendChat(channel.url, note());
      expect(sent, body).toMatchObject({ state: "gone", status });
      expect(sent.state === "gone" && sent.why).toMatch(/copy|Make a webhook/);
    }
    expect(await sendChat(["https://hooks.slack.com/services", "T1", "B1", "nobody"].join("/"), note())).toMatchObject({ state: "gone", status: 404 });
  });
  it("can be a no, which costs one message and not the webhook", async () => {
    for (const [channel, status, body, why] of [[chats.slack(), 403, "action_prohibited", "Slack does not let this webhook post. An admin there may have restricted it."], [chats.discord(), 400, '{"code":220001}', "This channel of Discord is a forum. Make a webhook for an ordinary text channel."], [chats.discord(), 400, '{"code":50035}', "Discord turned the message down (400)."], [chats.teams(), 400, '{"error":{"code":"WorkflowTriggerIsNotEnabled"}}', "The workflow in Teams is switched off. Switch it on again."], [chats.teams(), 401, "", "The workflow in Teams does not let this message in. Let anyone trigger it."]] as const) {
      channel.answer = say(status, body);
      expect(await sendChat(channel.url, note())).toEqual({ state: "refused", status, why });
    }
  });
  it("never leads us on, and never says more than our own words", async () => {
    const channel = chats.slack(), other = own();
    channel.answer = say(302, "", { location: other.url });
    expect(await sendChat(channel.url, note())).toEqual({ state: "refused", why: expect.stringContaining("Slack leads this address on to another one. In Slack, add an app") });
    expect(other.came).toEqual([]);
    channel.answer = say(418, "\u001b[2Jsecret of the other side");
    expect(JSON.stringify(await sendChat(channel.url, note()))).not.toContain("secret");
    // The log has it, without the address and without signs that could rewrite a screen.
    const said = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(said).toContain("418 [2Jsecret of the other side");
    expect(said).not.toContain("T0TEST");
    expect(await sendChat(other.url, note())).toEqual({ state: "refused", why: "This is not the address of a channel." });
  });
});

describe("the address of a webhook", () => {
  const discord = ["https://discord.com/api/webhooks", "12", "a-b_c"].join("/");
  it("tells where it goes", () => {
    expect(readHook(` ${["https://hooks.slack.com/services", "T1", "B1", "x"].join("/")}?a=b `)).toEqual({ kind: "slack", url: ["https://hooks.slack.com/services", "T1", "B1", "x"].join("/"), host: "hooks.slack.com" });
    for (const same of [discord, discord.replace("discord.com", "discordapp.com"), discord.replace("discord.com", "ptb.discord.com"), discord.replace("/api/", "/api/v10/"), `${discord}/slack`, `${discord}/?wait=true`]) expect(readHook(same)).toEqual({ kind: "discord", url: discord, host: "discord.com" });
    expect(readHook(`${discord}?thread_id=77&x=1`).url).toBe(`${discord}?thread_id=77`);
    expect(readHook("https://prod-1.westus.logic.azure.com:443/workflows/a/triggers/manual/paths/invoke?sig=x").kind).toBe("teams");
    expect(readHook("https://default1.2.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/a/triggers/manual/paths/invoke?sig=x").kind).toBe("teams");
    expect(readHook("https://hooks.example.com/in?a=1#b")).toEqual({ kind: "own", url: "https://hooks.example.com/in?a=1", host: "hooks.example.com" });
    for (const like of ["https://hooks.slack.com.example.com/services/a/b/c", "https://notdiscord.com/api/webhooks/1/a", "https://logic.azure.com.example.com/triggers/"]) expect(readHook(like).kind).toBe("own");
  });
  it("is explained when it is another one", () => {
    for (const [address, words] of [["https://app.slack.com/client/T1/C1", "incoming webhook"], ["https://hooks.slack.com/triggers/T1/1/x", "incoming webhook"], ["https://discord.com/channels/1/2", "Integrations"], ["https://discord.gg/abc", "Integrations"], ["https://teams.microsoft.com/l/channel/x", "Send webhook alerts to a channel"], ["https://acme.webhook.office.com/webhookb2/x", "switched addresses like this one off"], ["https://prod-1.westus.logic.azure.com/workflows/a", "not the address of a webhook"]]) expect(error(() => readHook(address)), address).toContain(words);
    for (const address of ["", "x", "ftp://example.com", "http://other.example.com/in", "https://a:b@example.com/", "https://example.com:8443/", null, 7, `https://example.com/${"x".repeat(2_000)}`]) expect(error(() => readHook(address)), String(address)).not.toBe("it worked");
  });
});

describe("a program of the customer's own", () => {
  it("gets JSON that it can check, by the rules of Standard Webhooks", async () => {
    const channel = own(), { hooks: [hook] } = await set(channel);
    expect(await sendToHook("s1", hook.id, note({ lines: [{ text: "One", url: HOME }], link: { label: "Open", url: `${HOME}/x` } }), what())).toEqual({ state: "sent", status: 204 });
    const [{ headers, body, path }] = channel.came;
    expect(headers["webhook-id"]).toBe("msg_1");
    expect(path).toContain("?key=k");
    // The time in the body is that of what happened, the one in the header that of this try.
    expect(JSON.parse(body)).toEqual({ type: "alert.payment", timestamp: "2026-12-23T12:00:00.000Z", data: { account: "acct_7", amount: 49, currency: "EUR", site: { id: "s1", name: "Shop" }, message: { subject: "A payment came in", text: "Growth, EUR 49.00", lines: [{ text: "One", url: HOME }], url: `${HOME}/x` } } });
    channel.secret = `whsec_${Buffer.alloc(32).toString("base64")}`;
    expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "later", status: 401 });
  });
  it("gets what a stranger wrote exactly as it was, and nothing without words when there are none", async () => {
    const channel = own(), { hooks: [hook] } = await set(channel);
    for (const name of nasty) { await sendToHook("s1", hook.id, note({ body: fill("{{campaign}}", { campaign: name }) }), what({ about: { campaign: name, site: "mine" } })); expect(JSON.parse(channel.came.at(-1)!.body).data).toMatchObject({ campaign: name, site: { id: "s1" }, message: { text: name } }); }
    await sendToHook("s1", hook.id, undefined, what({ type: "account.erased", about: { account: "acct_7" } }));
    expect(JSON.parse(channel.came.at(-1)!.body)).toMatchObject({ type: "account.erased", data: { account: "acct_7", site: { id: "s1", name: "Shop" } } });
    expect(JSON.parse(channel.came.at(-1)!.body).data.message).toBeUndefined();
  });
  it("gets at most 20 kB", () => {
    const happened = { type: "a.b", at: new Date(), site: { id: "s1", name: "x" } }, lines = Array.from({ length: 900 }, (_, i) => ({ text: `${i} ${"ä".repeat(60)}`, url: HOME }));
    for (const body of [ownBody(happened, note({ lines })), ownBody({ ...happened, about: { big: "x".repeat(30_000) } }, note({ lines }))]) { expect(Buffer.byteLength(body)).toBeLessThanOrEqual(20_000); expect(JSON.parse(body).data.message.lines.length).toBeGreaterThan(10); expect(JSON.parse(body).data.shortened).toBe(true); }
    expect(JSON.parse(ownBody(happened, note({ lines: lines.slice(0, 5) }))).data).toMatchObject({ message: { lines: lines.slice(0, 5) } }); expect(ownBody(happened, note({ lines: lines.slice(0, 5) }))).not.toContain("shortened");
    expect(JSON.parse(ownBody({ ...happened, about: { big: "x".repeat(30_000) } })).data).toEqual({ shortened: true, site: { id: "s1", name: "x" } });
  });
  it("is told in short what came back, and is asked again while it could still work", async () => {
    const channel = own(), { hooks: [hook] } = await set(channel), send = async (answer: Channel["answer"]) => { channel.answer = answer; return sendToHook("s1", hook.id, note(), what()); };
    expect(await send(say(500, "<h1>secret stack</h1>"))).toEqual({ state: "later", status: 500, why: "hooks.example.com answered 500. Something broke over there.", wait: 60_000 });
    expect(await send(say(404))).toMatchObject({ state: "later", why: "hooks.example.com answered 404. There is nothing at this address." });
    expect(await send(say(429, "", { "retry-after": "600" }))).toMatchObject({ state: "later", wait: 600_000 });
    expect(await send(say(301, "", { location: "https://hooks.example.com/other" }))).toMatchObject({ state: "later", why: "hooks.example.com leads on to another address, such as one with a slash at the end. Give that one instead." });
    expect(await send(response => response.writeHead(200).end("x".repeat(600_000)))).toMatchObject({ state: "later", why: "hooks.example.com: The answer was too large." });
    vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => { expect(ms).toBe(10_000); const early = new AbortController(); setTimeout(() => early.abort(new DOMException("late", "TimeoutError")), 50); return early.signal; });
    expect(await send(() => {})).toMatchObject({ state: "later", why: "hooks.example.com did not answer within ten seconds." });
    vi.restoreAllMocks();
    // The page shows our words, with nothing of the answer, and the next message that arrives takes them away.
    expect((await listHooks("s1"))[0]).toMatchObject({ error: "hooks.example.com did not answer within ten seconds.", failingSince: expect.any(Date), enabled: true });
    expect(await send(undefined)).toMatchObject({ state: "sent" });
    expect((await listHooks("s1"))[0]).toMatchObject({ error: null, failingSince: null });
  });
  it("is never one of our own network, however its name leads there", async () => {
    const channel = own(), { hooks: [hook] } = await set(channel);
    for (const ip of ["127.0.0.1", "10.0.0.7", "169.254.169.254", "::1"]) {
      holder.__frondsightOutside = { find: async () => ["203.0.113.7", ip], open: () => { throw new Error("It was called"); } };
      expect(await sendToHook("s1", hook.id, note(), what()), ip).toMatchObject({ state: "refused", why: "This address leads into a network of its own. Only addresses on the internet can be called." });
    }
  });
  it("can say that it wants no more", async () => {
    const channel = own(), { hooks: [hook] } = await set(channel);
    channel.answer = say(410);
    const sent = await sendToHook("s1", hook.id, note(), what());
    expect(sent).toMatchObject({ state: "gone", off: { subject: 'Messages to "hooks.example.com" are switched off', lines: ['"hooks.example.com" takes no more messages about Shop.', "hooks.example.com answered 410, which says that it wants no more messages.", "When it is right again, send a test and switch it on."] } });
    expect(await sendToHook("s1", hook.id, note(), what())).toEqual({ state: "refused", why: "This address is switched off." });
    expect(channel.came).toHaveLength(1);
  });
  it("can change the secret without losing a message", async () => {
    const channel = own(), { hooks: [hook] } = await set(channel), first = channel.secret!, second = await renewSecret("s1", hook.id);
    expect(second).toMatch(/^whsec_[\w+/]{43}=$/);
    for (const secret of [first, second]) { channel.secret = secret; expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "sent" }); }
    // A day later the one before is worth nothing.
    await renewSecret("s1", hook.id, Date.now() - 90_000_000);
    channel.secret = second;
    expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "later", status: 401 });
    expect(await failed(renewSecret("s2", hook.id))).toContain("no longer on the list");
  });
});

describe("the list of a site", () => {
  it("never gives an address or a secret out again, and the table alone is worth nothing", async () => {
    const channels = [own(), chats.slack("s"), chats.discord("s"), chats.teams("s")], { hooks } = await set(...channels), list = await listHooks("s1");
    expect(list.map(hook => [hook.name, hook.kind, hook.host, hook.works])).toEqual([["hooks.example.com", "own", "hooks.example.com", true], ["Slack", "slack", "hooks.slack.com", true], ["Discord", "discord", "discord.com", true], ["Teams", "teams", "prod-01.westeurope.logic.azure.com", true]]);
    const shown = JSON.stringify([list, hooks, await sql("select * from frondsight.hooks")]);
    for (const secret of ["key=k", "T0TEST", "token-s", "sig=s", channels[0].secret!.slice(6)]) expect(shown).not.toContain(secret);
    // A chat has its secret in the address, so there is none to show.
    expect(channels.slice(1).map(channel => channel.secret)).toEqual([undefined, undefined, undefined]);
  });
  it("belongs to one site", async () => {
    const { hooks: [hook], by } = await set(own()), other = await makeSite("s2");
    expect(await listHooks("s2")).toEqual([]);
    expect(await failed(changeHook("s2", hook.id, by, { name: "Mine" }))).toContain("no longer on the list");
    expect(await failed(testHook(other, hook.id))).toContain("no longer on the list");
    expect(await sendToHook("s2", hook.id, note(), what())).toEqual({ state: "refused", why: "This address is no longer on the list." });
    await removeHook("s2", hook.id); await removeHook("s1", "x");
    expect(await listHooks("s1")).toHaveLength(1);
    await removeHook("s1", hook.id);
    expect(await listHooks("s1")).toEqual([]);
    expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "refused" });
  });
  it("has room for ten, for twenty in a workspace and for five in a trial, also when two come at once", async () => {
    const workspace = await workspaceIn("open"), by = { id: (await makeMember("jo@example.com", "admin", workspace)).id, admin: true }, add = (site: string) => addHook(site, by, { address: `https://hooks.example.com/${++nth}` });
    for (const id of ["s1", "s2", "s3"]) await makeSite(id, { workspace_id: workspace });
    for (let n = 0; n < 9; n++) await add("s1");
    expect((await Promise.allSettled([add("s1"), add("s1")])).map(one => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await failed(add("s1"))).toBe("A site has room for 10 addresses for messages. Remove what you no longer need, or write to support@example.com.");
    for (let n = 0; n < 9; n++) await add("s2");
    expect((await Promise.allSettled([add("s2"), add("s3")])).map(one => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await failed(add("s3"))).toBe("A workspace has room for 20 addresses for messages. Remove what you no longer need, or write to support@example.com.");
    const trial = await workspaceIn("trial"); await makeSite("t1", { workspace_id: trial }); await makeMember("jo@example.com", "admin", trial);
    for (let n = 0; n < 5; n++) await add("t1");
    expect(await failed(add("t1"))).toBe("During the trial a workspace has room for 5 addresses for messages. Choose a plan to add more.");
  });
  it("holds each address once", async () => {
    const channel = own(), { by, hooks: [hook] } = await set(channel);
    expect(await failed(addHook("s1", by, { address: channel.url }))).toBe('This address is on the list already, as "hooks.example.com".');
    const both = await Promise.allSettled([1, 2].map(() => addHook("s1", by, { address: "https://hooks.example.com/twice" })));
    expect(both.map(one => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await changeHook("s1", hook.id, by, { address: channel.url })).hook.works).toBe(true);
    expect(await failed(changeHook("s1", hook.id, by, { address: "https://hooks.example.com/twice" }))).toContain("on the list already");
    expect(await failed(addHook("nowhere", by, { address: "https://hooks.example.com/x" }))).toBe("This site no longer exists.");
  });
  it("asks for a test again when an address changes, and gives a secret to a program that was a channel before", async () => {
    const slack = chats.slack("c"), { by, site, hooks: [hook] } = await set(slack), next = own();
    expect(await changeHook("s1", hook.id, by, { name: " Sales  team " })).toEqual({ hook: { ...hook, name: "Sales team", works: true, lastAt: expect.any(Date) } });
    expect(await failed(changeHook("s1", hook.id, by, { name: "jo@example.com" }))).toContain("Give the address a name.");
    const changed = await changeHook("s1", hook.id, by, { address: next.url });
    expect(changed).toMatchObject({ hook: { name: "Sales team", kind: "own", works: false }, secret: expect.stringMatching(/^whsec_/) });
    expect(await sendToHook("s1", hook.id, note(), what())).toEqual({ state: "refused", why: "Nothing goes there until a test has arrived. Send one." });
    expect(next.came).toEqual([]);
    next.secret = changed.secret;
    expect(await testHook(site, hook.id)).toMatchObject({ ok: true, status: 204, text: "hooks.example.com took the test." });
    expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "sent" });
  });
  it("says who put each address there, because it goes on getting messages when they leave", async () => {
    const { site, by, hooks: [hook, other] } = await set(own(), own()), sam = await makeMember("sam@example.com", "admin", site.workspace_id), makers = async () => (await listHooks("s1")).map(one => [one.name, one.madeBy, one.maker]);
    await changeHook("s1", hook.id, { id: sam.id, admin: true }, { name: "Till" });
    expect(await makers()).toEqual([["Till", by.id, "jo@example.com"], [other.name, by.id, "jo@example.com"]]);
    // Whoever puts in another address has it from then on.
    expect((await changeHook("s1", hook.id, { id: sam.id, admin: true }, { address: own().url })).hook.madeBy).toBe(sam.id);
    await makeSite("s2", { workspace_id: site.workspace_id, name: "Blog" }); await addHook("s2", by, { address: chats.slack().url });
    expect((await sql("select url_enc from frondsight.hooks order by created_at, id")).map(row => hostOf(row.url_enc))).toEqual(["hooks.example.com", "hooks.example.com", "hooks.slack.com"]); expect(hostOf("bm90IG91cnMgYXQgYWxsLCBub3Qgb3VycyBhdCBhbGw=")).toBe("");
    await sql("delete from frondsight.workspace_members where member_id = $1", [sam.id]); expect((await makers())[0]).toEqual(["Till", sam.id, null]);
    await sql("delete from frondsight.members where id = $1", [sam.id]); expect(await listHooks("s1")).toMatchObject([{ name: "Till", madeBy: null, maker: null, enabled: true }, { maker: "jo@example.com" }]);
  });
  it("says so when APP_SECRET is another one", async () => {
    const { hooks: [hook], site } = await set(own());
    await sql("update frondsight.hooks set url_enc = 'bm90IG91cnMgYXQgYWxsLCBub3Qgb3VycyBhdCBhbGw='");
    expect((await listHooks("s1"))[0]).toMatchObject({ host: "", error: "The address was saved with another APP_SECRET and cannot be read any more. Put it in again." });
    expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "refused" });
    expect(await testHook(site, hook.id)).toMatchObject({ ok: false, text: expect.stringContaining("another APP_SECRET") });
  });
});

describe("a test", () => {
  it("says what came back, how long it took, and nothing of the answer", async () => {
    const channel = own(), { site, hooks: [hook] } = await set(channel);
    expect(channel.came).toEqual([]);
    channel.answer = response => { setTimeout(() => response.writeHead(500).end("their secret"), 60); };
    const tested = await testHook(site, hook.id);
    expect(tested).toEqual({ ok: false, status: 500, ms: expect.any(Number), text: "hooks.example.com answered 500. Something broke over there." });
    expect(tested.ms).toBeGreaterThanOrEqual(59);
    // A test that fails is no message that was lost.
    expect(await stored(hook.id)).toMatchObject({ failing_since: null, last_error: tested.text });
    expect(JSON.parse(channel.came[0].body)).toMatchObject({ type: "hook.test", data: { site: { id: "s1", name: "Shop" }, message: { subject: "Messages from FrondSight about Shop" } } });
  });
  it("cannot be used to call somebody all day", async () => {
    const { site, hooks: [hook] } = await set(own());
    for (let n = 0; n < 19; n++) await testHook(site, hook.id);
    expect(await failed(testHook(site, hook.id))).toBe("That was a lot of tests. Wait a minute, then try again.");
  });
});

describe("messages in a day", () => {
  it("are 2,000 for a workspace, whatever its sites, and 200 in a trial", async () => {
    const { hooks: [hook], site } = await set(own()), limiter = limits.hooks;
    limiter.allow(site.workspace_id, 1_999);
    expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "sent" });
    expect(await sendToHook("s1", hook.id, note(), what())).toEqual({ state: "later", why: "This workspace sent as many messages to web addresses as a day has room for.", wait: 3_600_000 });
    // Nothing is held against the address for that.
    expect((await stored(hook.id)).failing_since).toBeNull();
    const trial = await workspaceIn("trial"), channel = own(); await makeSite("t1", { workspace_id: trial });
    const { hook: other, secret } = await addHook("t1", { id: (await makeMember("bo@example.com", "admin", trial)).id, admin: true }, { address: channel.url });
    channel.secret = secret;
    await testHook({ id: "t1", name: "x", workspace_id: trial }, other.id);
    limiter.allow(trial, 1_990);
    expect(await sendToHook("t1", other.id, note(), what())).toMatchObject({ state: "sent" });
    expect(await sendToHook("t1", other.id, note(), what())).toMatchObject({ state: "later", wait: 3_600_000 });
  });
});

describe("an address where nothing arrives", () => {
  const failing = (days: number) => sql("update frondsight.hooks set failing_since = now() - $1 * interval '1 day'", [days]);
  it("is switched off after five days, once a message had all its tries", async () => {
    const channel = own(), { hooks: [hook], by } = await set(channel);
    channel.answer = say(500);
    await failing(30);
    // The first tries of a message after a quiet month change nothing.
    for (const tried of [0, 1, 2, 3]) expect((await sendToHook("s1", hook.id, note(), what(), tried)).off).toBeUndefined();
    await failing(4.9);
    expect((await sendToHook("s1", hook.id, note(), what(), 4)).off).toBeUndefined();
    await failing(5.1);
    const both = await Promise.all([1, 2].map(() => sendToHook("s1", hook.id, note(), what(), 4)));
    expect(both.filter(one => one.off)).toHaveLength(1);
    expect(both.find(one => one.off)!.off).toEqual({ key: `hook ${hook.id} off`, subject: 'Messages to "hooks.example.com" are switched off', lines: ['Nothing arrived at "hooks.example.com" for five days, so no more messages about Shop go there.', "hooks.example.com answered 500. Something broke over there.", "When it is right again, send a test and switch it on."] });
    expect((await listHooks("s1"))[0].enabled).toBe(false);
    expect((await changeHook("s1", hook.id, by, { enabled: true })).hook).toMatchObject({ enabled: true, failingSince: null, error: null, works: true });
  });
  it("is another one once it was changed", async () => {
    const channel = own(), { hooks: [hook], by } = await set(channel), next = own();
    channel.answer = response => { void changeHook("s1", hook.id, by, { address: next.url }).then(() => response.writeHead(410).end()); };
    expect((await sendToHook("s1", hook.id, note(), what())).off).toBeUndefined();
    expect((await listHooks("s1"))[0]).toMatchObject({ enabled: true, error: null, failingSince: null });
  });
  it("gets nothing once the site is closed", async () => {
    const { hooks: [hook] } = await set(own());
    await sql("update frondsight.sites set closed_at = now()");
    expect(await sendToHook("s1", hook.id, note(), what())).toEqual({ state: "refused", why: "This address is no longer on the list." });
  });
});

describe("an install of one's own", () => {
  it("lets only an admin name an address in its own network, also when the name leads there later", async () => {
    const back = hostedOn({ HOSTED: undefined }), channel = chats.channel("http://n8n.example.internal/in"), member = await makeMember(), site = await makeSite("s1");
    try {
      const find = (ip: string) => { holder.__frondsightOutside = { instead: chats.instead, find: async () => [ip] }; };
      find("10.0.0.7");
      expect(await failed(addHook("s1", { id: member.id, admin: false }, { address: channel.url }))).toBe("This address leads into your own network. Ask an admin to add it.");
      const { hook, secret } = await addHook("s1", { id: member.id, admin: true }, { address: channel.url });
      channel.secret = secret;
      expect(await testHook(site, hook.id)).toMatchObject({ ok: true });
      const outside = chats.channel("https://moves.example.com/in"); find("93.184.216.34");
      // Without https the name could lead there between the look and the call.
      expect(await failed(addHook("s1", { id: member.id, admin: false }, { address: "http://moves.example.com/in" }))).toBe("This is not an address that can be called. It has to begin with https://."); expect(await listHooks("s1")).toHaveLength(1);
      const { hook: moving, secret: second } = await addHook("s1", { id: member.id, admin: false }, { address: outside.url });
      outside.secret = second;
      expect(await testHook(site, moving.id)).toMatchObject({ ok: true });
      find("169.254.169.254");
      expect(await sendToHook("s1", moving.id, note(), what())).toEqual({ state: "refused", why: "This address leads into your own network now. An admin has to put it in again." });
      expect(outside.came).toHaveLength(1);
      expect(await sendToHook("s1", hook.id, note(), what())).toMatchObject({ state: "sent" });
    } finally { back(); }
  });
});

it("is quick to write", () => {
  const big = note({ body: fill("{{campaign}}\n".repeat(100), { campaign: "*a* <@1> x.y ".repeat(15) }), lines: Array.from({ length: 200 }, (_, i) => ({ text: `acct_${i} *x*`, url: `${HOME}/${i}` })) }), before = process.cpuUsage();
  for (let n = 0; n < 20; n++) { slackBody(big); discordBody(big); teamsBody(big); ownBody({ type: "a.b", at: new Date(), site: { id: "s1", name: "x" } }, big); }
  // Milliseconds of work, and not by the clock, which also counts how long this waits for others on a busy machine.
  expect(process.cpuUsage(before).user / 20_000).toBeLessThan(100);
});
