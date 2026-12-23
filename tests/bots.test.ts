import { generateKeyPairSync, sign as signWith } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { BlockList, isIPv6, type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, reset, sql, stop } from "./helpers.ts";
import { nameServer, reverseOf, type Answer, type Question } from "./bots/name-server.ts";
import type { Outside } from "../lib/core/outside.ts";
import { addressIn, Blocks, readList } from "../lib/bots/addresses.ts";
import { BOTS, CLASSES, FILTER, KINDS, LISTS, ROBOTS_ONLY, UNNAMED, type Bot } from "../lib/bots/data.ts";
import { blocksOf, CHORE, fetchesLists, fetchKeys, fetchList, isListed, isListedNow, isSigned, listsNow, nextList, readFound, SOURCES, type Found } from "../lib/bots/fetched.ts";
import { botById, findBot, findSigned, isKnownBot, mayNameBot } from "../lib/bots/known.ts";
import { COPIES } from "../lib/bots/lists/copies.ts";
import { hasName } from "../lib/bots/names.ts";
import { prove, proveNow } from "../lib/bots/proof.ts";
import { checkSignature, readKeys, signedText, thumbprint, type Signed } from "../lib/bots/signature.ts";

const read = (name: string) => readFileSync(new URL(`bots/${name}`, import.meta.url), "utf8"), json = (name: string) => JSON.parse(read(name));
const people: string[] = json("people.json"), GPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot";
const holder = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightBotNames?: unknown; __frondsightBotLists?: unknown; __frondsightNameServers?: string[] };
const servers: Server[] = [], undo: (() => unknown)[] = [];
/** Everything that is called goes to one server of this test, with the host that was meant in front of the path. */
async function world(serve: RequestListener) {
  const server = createServer(serve); servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  holder.__frondsightOutside = { instead: url => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${url.host}` };
}
async function names(answer: (question: Question) => Answer | Promise<Answer>) { const server = await nameServer(answer); undo.push(server.stop); holder.__frondsightNameServers = [server.address]; return server; }
const forget = () => { delete holder.__frondsightBotNames; delete holder.__frondsightBotLists; };
beforeEach(async () => { await reset(); await sql("delete from frondsight.chores where site_id is null"); forget(); });
afterEach(async () => { vi.useRealTimers(); delete process.env.BOT_LISTS; delete holder.__frondsightOutside; delete holder.__frondsightNameServers; for (const end of undo.splice(0)) await end(); await Promise.all(servers.splice(0).map(server => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }))); });
afterAll(stop);

describe("the list of bots", () => {
  it("has everything that a page says about a bot, each once", () => {
    expect(BOTS).toHaveLength(144);
    expect(new Set(BOTS.map(bot => bot.id)).size).toBe(144);
    for (const bot of BOTS) {
      expect(bot.id).toMatch(/^[a-z0-9-]{2,40}$/);
      expect(Object.keys(CLASSES)).toContain(bot.class);
      if (bot.kind) expect(Object.keys(KINDS)).toContain(bot.kind);
      expect(bot.does.length, bot.id).toBeGreaterThan(10);
      for (const id of bot.lists ?? []) expect(LISTS[id], `${bot.id} ${id}`).toBeDefined();
      for (const ending of bot.dns ?? []) expect(ending, bot.id).toMatch(/^\.?[a-z0-9.-]+\.[a-z]{2,}$/);
      if (bot.source) expect(bot.source).toMatch(/^https:\/\//);
      // Only a signature shows the ones without a name.
      expect(bot.match.length > 0 || !!bot.keys, bot.id).toBe(true);
    }
    expect(ROBOTS_ONLY).toHaveLength(4); expect(UNNAMED).toHaveLength(4);
  });
  it("is what the files for customers look for, roughly", () => {
    const rough = new RegExp(FILTER, "i"), through = (bot: Bot) => (bot.agent ? [bot.agent] : bot.match).some(text => rough.test(text.length < 40 ? ` ${text}` : text));
    expect(people.filter(agent => rough.test(agent))).toEqual([]);
    expect(BOTS.filter(bot => bot.match.length && !through(bot)).map(bot => bot.id)).toEqual(["google-old-agents", "google-imageproxy", "google-lighthouse", "apple-podcasts", "facebook-old"]);
  });
});

describe("finding a bot", () => {
  const slowly = (text: string) => { const small = text.slice(0, 2_000).toLowerCase(); return BOTS.find(bot => bot.match.some(part => small.includes(part.toLowerCase()))); };
  it("goes by its name, in any case, and by the first in the list", () => {
    for (const bot of BOTS) {
      for (const part of bot.match) for (const text of [part, part.toUpperCase(), `Mozilla/5.0 (compatible; ${part.toLowerCase()})`]) expect(findBot(text)?.id, text).toBe(slowly(text)?.id);
      if (bot.agent && bot.match.length) expect(findBot(bot.agent)?.id, bot.agent).toBe(bot.id);
    }
    expect(findBot(GPT)?.id).toBe("gptbot");
    expect(findBot("Googlebot/2.1 AppEngine-Google; (+http://code.google.com/appengine; appid: x)")?.id).toBe("google-cloud-apps");
    expect(botById("gptbot")?.company).toBe("OpenAI"); expect(botById("nobody")).toBeUndefined();
  });
  it("takes nobody for a bot who is none", () => {
    expect(people.length).toBeGreaterThan(50);
    expect(people.filter(isKnownBot)).toEqual([]);
    for (const text of ["", null, undefined, "bot", "Mozilla/5.0 (Linux; Android 12; CUBOT NOTE 20)"]) expect(isKnownBot(text)).toBe(false);
  });
  it("finds the same as a slow search, wherever a name stands, and reads no more than 2,000 letters", () => {
    const all = BOTS.flatMap(bot => bot.match);
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most;
    for (let i = 0; i < 3_000; i++) {
      const parts = Array.from({ length: random(4) + 1 }, () => { const from = random(3) ? people[random(people.length)] : all[random(all.length)], at = random(from.length); return random(2) ? from : from.slice(at, at + random(30)); }), text = parts.join(["", " ", "/", "ß"][random(4)]);
      expect(findBot(text)?.id, text).toBe(slowly(text)?.id);
    }
    expect(findBot(`${" ".repeat(1_994)}GPTBot`)?.id).toBe("gptbot"); expect(findBot(`${" ".repeat(1_995)}GPTBot`)).toBeUndefined();
  });
  it("needs a signature for the one that comes as a browser", () => {
    const said = ['"https://chatgpt.com"', 'sig1="https://chatgpt.com"', '"https://chatgpt.com/.well-known/http-message-signatures-directory"', '"https://chatgpt.com.example.net"', '"http://chatgpt.com"', "https://chatgpt.com", undefined, null, ""];
    expect(said.map(text => findSigned(text)?.id ?? null)).toEqual(["chatgpt-agent", "chatgpt-agent", "chatgpt-agent", null, null, null, null, null, null]);
  });
  it("sees in a whole line whether it can be about a bot, in any of the ways to write it", () => {
    for (const bot of BOTS) for (const part of bot.match) for (const line of [JSON.stringify({ ua: part }), `{"ua":"${part.replaceAll("/", "\\/")}"}`, `${"x".repeat(5_000)}${part}`]) expect(mayNameBot(line), line.slice(0, 80)).toBe(true);
    for (const agent of people) expect(mayNameBot(JSON.stringify({ url: "https://example.com/", ua: agent, ip: "198.51.100.7" })), agent).toBe(false);
    expect(mayNameBot(JSON.stringify({ ua: people[0], signatureAgent: '"https://chatgpt.com"' }))).toBe(true);
  });
  it("costs next to nothing for people", () => {
    const thousand = Array.from({ length: 1_000 }, (_, i) => people[i % people.length]);
    let best = Infinity;
    for (let i = 0; i < 200; i++) { const from = performance.now(); for (const agent of thousand) isKnownBot(agent); best = Math.min(best, performance.now() - from); }
    expect(best).toBeLessThan(1);
  });
});

describe("a list of addresses", () => {
  const prefixes = (text: string) => readList(text, { form: "prefixes" });
  it("comes in each of the forms that makers use", () => {
    expect(prefixes('{"creationTime":"x","prefixes":[{"ipv4Prefix":"192.0.2.0/24"},{"ipv6Prefix":"2001:DB8::/32"},{"ip_prefix":"198.51.100.7/32"},{"ipv4Prefix":"192.0.2.0/24"}]}')).toEqual(["192.0.2.0/24", "2001:db8:0:0:0:0:0:0/32", "198.51.100.7/32"].map(block => block.replace("2001:db8:0:0:0:0:0:0", addressIn("2001:db8::")!)));
    expect(readList("# ours\n192.0.2.1\r\n\n198.51.100.0/24\n", { form: "lines" })).toEqual(["192.0.2.1/32", "198.51.100.0/24"]);
    const sail = '[[prefix_sets]]\nname = "s" # "x"\nipv4_prefixes = ["192.0.2.0/24", # "10.0.0.0/8"\n]\nipv6_prefixes = ["2001:db8::/32"]\n[[services]]\nname = "x"\nprefix_sets = ["S"]\nipv4_prefixes = ["198.51.100.7"]\n';
    expect(readList(sail, { form: "sail", service: "X" })).toHaveLength(3);
    expect(() => readList(sail, { form: "sail", service: "y" })).toThrow("empty");
  });
  it("does not replace the last one when something is wrong with it", () => {
    for (const text of ["", "{}", "[]", "null", '{"prefixes":[]}', '{"prefixes":{}}', '{"prefixes":[null]}', '{"prefixes":[{"ipv4Prefix":"0.0.0.0/0"}]}', '{"prefixes":[{"ipv4Prefix":"10.0.0.0/8"}]}', '{"prefixes":[{"ipv6Prefix":"2000::/3"}]}', '{"prefixes":[{"ipv4Prefix":"<html>"}]}', '{"prefixes":[{"ipv4Prefix":"192.0.2.0/24"},{"ipv4Prefix":"192.0.2.0/33"}]}', '{"prefixes":[{"ipv4Prefix":"192.0.2.0/24/1"}]}', "<html><body>Sorry</body></html>"]) expect(() => prefixes(text), text).toThrow();
    for (const text of ["<html>\n<body>", "# nothing\n", "192.0.2.1 # ours"]) expect(() => readList(text, { form: "lines" }), text).toThrow();
    expect(() => readList(Array.from({ length: 50_001 }, (_, i) => `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`).join("\n"), { form: "lines" })).toThrow("50001 blocks");
  });
  it("is looked up like the one of Node, for every list that comes with the code", () => {
    let seed = 11;
    const random = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most;
    expect(Object.keys(COPIES)).toHaveLength(37);
    for (const [id, { at, blocks: text }] of Object.entries(COPIES)) {
      const all = text.split(/\s+/), own = new Blocks(all), node = new BlockList();
      expect(at).toMatch(/^20\d\d-\d\d-\d\d$/);
      expect(readList(all.join("\n"), { form: "lines" }), id).toEqual(all);
      for (const block of all) { const [ip, bits] = block.split("/"); node.addSubnet(ip, Number(bits), isIPv6(ip) ? "ipv6" : "ipv4"); }
      for (let i = 0; i < 60; i++) {
        const [ip] = all[random(all.length)].split("/"), near = isIPv6(ip) ? addressIn(ip.replace(/[^:]*$/, random(65_536).toString(16)))! : ip.split(".").map((part, at) => (at < 2 ? part : (Number(part) + random(3)) % 256)).join(".");
        for (const address of [ip, near]) expect(own.has(address), `${id} ${address}`).toBe(node.check(address, isIPv6(address) ? "ipv6" : "ipv4"));
      }
    }
  });
  it("knows an address in every way that servers and proxies write it", () => {
    const some = new Blocks(["192.0.2.0/24", "2001:db8::/32"]), found = (text: string | null) => { const address = addressIn(text); return !!address && some.has(address); };
    expect(["192.0.2.7", "::ffff:192.0.2.7", "192.0.2.7:4711", "2001:DB8::1", "[2001:db8::1]:4711", " 192.0.2.7 ", "192.0.3.7", "2001:db9::1", "", null, "192.0.2.7, 10.0.0.1", "192.0.2.777", "x".repeat(5_000)].map(found)).toEqual([true, true, true, true, true, true, false, false, false, false, false, false, false]);
    expect(new Blocks([]).has("192.0.2.7")).toBe(false);
  });
});

describe("a signed request", () => {
  const { directory, cases } = json("web-bot-auth.json") as { directory: { keys: { x: string; kid: string }[] }; cases: { name: string; at: string; request: { method: string; url: string; headers: Record<string, string> }; base: string; valid: boolean }[] };
  const keys = readKeys(JSON.stringify(directory)), asked = ({ request: { method, url, headers } }: (typeof cases)[number]): Signed => ({ method, url, signature: headers.signature, signatureInput: headers["signature-input"], signatureAgent: headers["signature-agent"] });
  for (const one of cases) it(`is read as the standard says: ${one.name}`, () => {
    expect(signedText(one.request.headers["signature-input"].split("=")[0], asked(one)).text).toBe(one.base);
    expect(checkSignature(asked(one), Date.parse(one.at), keys) === "good").toBe(one.valid);
  });
  const pair = generateKeyPairSync("ed25519"), x = pair.publicKey.export({ format: "jwk" }).x!, now = Date.parse("2026-12-23T10:00:00Z"), second = now / 1000;
  const signed = (parts: string, { input = `(${parts});created=${second};expires=${second + 60};keyid="${thumbprint({ x })}";tag="web-bot-auth"`, url = "https://example.com/a", method = "GET", agent = undefined as string | undefined } = {}): Signed => {
    const request = { method, url, signature: "", signatureInput: `s=${input}`, signatureAgent: agent };
    return { ...request, signature: `s=:${signWith(null, Buffer.from(signedText("s", request).text), pair.privateKey).toString("base64")}:` };
  };
  it("holds for its own site, page, time and key only", () => {
    const good = signed('"@authority"'), input = (change: (text: string) => string) => signed("", { input: change(good.signatureInput.slice(2)) });
    expect(checkSignature(good, now, [{ x }])).toBe("good");
    expect(checkSignature({ ...good, url: "https://other.example/a" }, now, [{ x }])).toBe("bad");
    expect(checkSignature(good, now, keys)).toBe("unknown"); expect(checkSignature(good, now, [])).toBe("unknown");
    expect(checkSignature(signed('"@target-uri" "@method"'), now, [{ x, kid: "k" }])).toBe("good");
    expect(checkSignature({ ...signed('"@authority" "@method"'), method: "HEAD" }, now, [{ x }])).toBe("bad");
    // It is not said what it is for, holds everywhere, has no end, or uses something else.
    expect(checkSignature(input(text => text.replace("web-bot-auth", "other")), now, [{ x }])).toBe("bad");
    expect(checkSignature(signed('"@method"'), now, [{ x }])).toBe("bad");
    expect(checkSignature(input(text => text.replace(/expires=\d+;/, "")), now, [{ x }])).toBe("bad");
    expect(checkSignature(input(text => `${text};alg="rsa-v1_5-sha256"`), now, [{ x }])).toBe("bad");
    expect([now - 61_000, now - 59_000, now + 59_000, now + 60_000].map(at => checkSignature(good, at, [{ x }]))).toEqual(["bad", "good", "good", "bad"]);
  });
  it("never keeps us busy, whatever its headers say", () => {
    const from = performance.now(), base = { method: "GET", url: "https://example.com/" };
    for (const text of ["", "=", "s=", "s=(", 's=("', `s=${"(".repeat(4_000)}`, `s=${'"a" '.repeat(1_200)}`, `s=("${"\\\\".repeat(2_000)}`, `s=(${'"@authority" '.repeat(300)});tag="web-bot-auth"`, "a".repeat(100_000), `s=:${"A".repeat(4_900)}`]) expect(checkSignature({ ...base, signature: text, signatureInput: text }, now, keys)).toBe("bad");
    expect(performance.now() - from).toBeLessThan(1_000);
  });
  it("has keys that are read from a directory, and never an empty one", () => {
    expect(thumbprint(keys[0])).toBe(directory.keys[0].kid);
    expect(readKeys(JSON.stringify({ keys: [{ kty: "RSA", n: "x" }, null, { kty: "OKP", crv: "Ed25519", x: "short" }, ...directory.keys] }))).toEqual([{ x: directory.keys[0].x, kid: directory.keys[0].kid }]);
    for (const text of ["", "{}", '{"keys":[]}', '{"keys":{}}', '{"keys":[{"kty":"RSA"}]}', "<html>"]) expect(() => readKeys(text), text).toThrow();
  });
});

describe("the name of an address", () => {
  const rows = json("dns.json") as { ip: string; bot: string; reverse: string[]; forward: Record<string, string[]>; proves: boolean; why?: string }[];
  const serving = (row: (typeof rows)[number]) => names(({ name, type }) => (type === "PTR" ? (name === reverseOf(row.ip) && row.reverse.length ? row.reverse : 3) : (row.forward[name]?.filter(ip => isIPv6(ip) === (type === "AAAA")) ?? 3)));
  for (const row of rows) it(`${row.proves ? "proves" : "does not prove"} ${row.bot}: ${row.reverse[0] ?? "none"} for ${row.ip}`, async () => {
    const server = await serving(row);
    expect(await hasName(addressIn(row.ip)!, botById(row.bot)!.dns!)).toBe(row.proves);
    // An address of nobody would be refused without a question, and try nothing.
    expect(server.asked.length).toBeGreaterThan(0);
  });
  it("is also found for an address of the newer kind", async () => {
    const ip = addressIn("2001:4860:4801::1")!;
    const server = await names(({ name, type }) => (type === "PTR" ? (name === reverseOf("2001:4860:4801::1") ? ["Crawl-1.Googlebot.com"] : 3) : type === "AAAA" && name === "crawl-1.googlebot.com" ? ["2001:4860:4801:0::1"] : 3));
    expect(await hasName(ip, [".googlebot.com"])).toBe(true);
    expect(server.asked.map(({ type }) => type)).toEqual(["PTR", "AAAA"]);
  });
  it("is asked for once a day, by however many at once, and not for an address of a private network", async () => {
    const server = await names(({ type }) => (type === "PTR" ? ["a.googlebot.com"] : ["66.249.66.1"]));
    expect(await Promise.all(Array.from({ length: 20 }, () => hasName("66.249.66.1", [".googlebot.com"])))).toEqual(Array(20).fill(true));
    expect(await hasName("66.249.66.1", [".googlebot.com"])).toBe(true);
    expect(server.asked).toHaveLength(2);
    for (const ip of ["10.0.0.7", "127.0.0.1", "192.168.1.1", addressIn("fd00::1")!]) expect(await hasName(ip, [".googlebot.com"])).toBe(false);
    expect(server.asked).toHaveLength(2);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 3_600_000 });
    expect(await hasName("66.249.66.1", [".googlebot.com"])).toBe(true);
    expect(server.asked).toHaveLength(4);
  });
  it("is asked for by ten at most at the same time", async () => {
    const server = await names(async ({ type }) => { await new Promise(done => setTimeout(done, 30)); return type === "PTR" ? ["x.example.com"] : 3; });
    expect(new Set(await Promise.all(Array.from({ length: 60 }, (_, i) => hasName(`66.249.66.${i}`, [".googlebot.com"]))))).toEqual(new Set([false]));
    expect(server.asked).toHaveLength(60);
    expect(server.most()).toBeLessThanOrEqual(10); expect(server.most()).toBeGreaterThan(5);
  });
  it("says nothing when the name server says nothing, and is asked for again soon after", async () => {
    let how: "silent" | "broken" | "well" = "silent";
    const server = await names(({ type }) => (how === "silent" ? null : how === "broken" ? 2 : type === "PTR" ? ["a.googlebot.com"] : ["66.249.66.1"])), from = Date.now();
    expect(await hasName("66.249.66.1", [".googlebot.com"])).toBeUndefined();
    expect(Date.now() - from).toBeLessThan(6_000);
    how = "broken";
    expect(await hasName("66.249.66.2", [".googlebot.com"])).toBeUndefined();
    how = "well";
    // Within ten minutes nobody asks again.
    const before = server.asked.length;
    expect(await hasName("66.249.66.1", [".googlebot.com"])).toBeUndefined();
    expect(server.asked).toHaveLength(before);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    expect(await hasName("66.249.66.1", [".googlebot.com"])).toBe(true);
  });
});

describe("lists that are kept up to date", () => {
  const row = (state: Found, at = new Date()) => sql("insert into frondsight.chores (id, ok_at, state) values ($1, $2, $3) on conflict (id, coalesce(site_id, '')) do update set ok_at = excluded.ok_at, state = excluded.state", [CHORE, at, JSON.stringify(state)]);
  const gptbot = botById("gptbot")!, later = (minutes: number) => Date.now() + minutes * 60_000;
  it("come with the code, and the newer ones from the row of the chore", async () => {
    expect(isListed(gptbot, "132.196.86.7")).toBe(true); expect(isListed(gptbot, "203.0.113.9")).toBe(false);
    await row({ lists: { "openai-gptbot": { at: "2027-01-01T00:00:00.000Z", blocks: "203.0.113.0/24", left: { "198.51.100.7/32": "2026-12-31T00:00:00.000Z" } } } });
    await readFound();
    expect(["203.0.113.9", "198.51.100.7", "132.196.86.7"].map(ip => isListed(gptbot, ip))).toEqual([true, true, false]);
    // It looks again after five minutes.
    await row({ lists: { "openai-gptbot": { at: "2027-01-02T00:00:00.000Z", blocks: "192.0.2.0/24" } } }, new Date(later(1)));
    await readFound(later(4)); expect(isListed(gptbot, "192.0.2.7")).toBe(false);
    await readFound(later(6)); expect(["203.0.113.9", "192.0.2.7"].map(ip => isListed(gptbot, ip))).toEqual([false, true]);
    // An older one than what a process has does not count, and neither does one that is older than the copy.
    await row({ lists: { "openai-gptbot": { at: "2020-01-01T00:00:00.000Z", blocks: "203.0.113.0/24" } } }, new Date(later(2)));
    await readFound(later(12)); expect(isListed(gptbot, "192.0.2.7")).toBe(true);
    forget(); await readFound(); expect(["203.0.113.9", "132.196.86.7"].map(ip => isListed(gptbot, ip))).toEqual([false, true]);
  });
  it("go on as they are when the database does not answer", async () => {
    await row({ lists: { "openai-gptbot": { at: "2027-01-01T00:00:00.000Z", blocks: "203.0.113.0/24" } } }); await readFound();
    await sql("alter table frondsight.chores rename to elsewhere");
    try { await readFound(later(6)); } finally { await sql("alter table frondsight.elsewhere rename to chores"); }
    expect(isListed(gptbot, "203.0.113.9")).toBe(true);
  });
  it("keep a block for another week after it left", () => {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day)), found: Found = {}, step = (blocks: string[], day: number) => { found.lists = { "openai-gptbot": nextList("openai-gptbot", found, blocks, at(day)) }; return Object.keys(found.lists["openai-gptbot"].left ?? {}); };
    const copy = blocksOf("openai-gptbot", {}).blocks;
    expect(step([...copy.slice(1), "203.0.113.0/24"], 1)).toEqual([copy[0]]);
    expect(step(copy.slice(1), 5)).toEqual([copy[0], "203.0.113.0/24"]);
    expect(step(copy.slice(1), 8)).toEqual(["203.0.113.0/24"]);
    expect(step([...copy.slice(1), "203.0.113.0/24"], 9)).toEqual([]);
    expect(blocksOf("openai-gptbot", found)).toEqual({ at: at(9).toISOString(), blocks: [...copy.slice(1), "203.0.113.0/24"], left: {} });
  });
  it("are fetched from their makers and nowhere else", async () => {
    const seen: string[] = [];
    await world((request, response) => {
      seen.push(request.url!);
      if (request.url!.startsWith("/openai.com/")) return void response.end('{"prefixes":[{"ipv4Prefix":"203.0.113.0/24"}]}');
      if (request.url!.startsWith("/index.commoncrawl.org/")) return void response.writeHead(302, { location: "https://evil.example/list.json" }).end();
      if (request.url!.startsWith("/chatgpt.com/")) return void response.end(read("web-bot-auth.json").replace(/^[^]*?"directory": /, "").replace(/,\s*"cases"[^]*$/, ""));
      if (request.url!.startsWith("/ahrefs.com/") || request.url!.startsWith("/api.ahrefs.com/")) return void response.writeHead(200, { "content-type": "text/html" }).end("<html>Just a moment</html>");
      response.writeHead(503).end('{"prefixes":[{"ipv4Prefix":"203.0.113.0/24"}]}');
    });
    expect(await fetchList("openai-gptbot")).toEqual(["203.0.113.0/24"]);
    await expect(fetchList("commoncrawl")).rejects.toThrow("another service");
    await expect(fetchList("ahrefs")).rejects.toThrow();
    await expect(fetchList("perplexity-bot")).rejects.toThrow("503");
    await expect(fetchList("nobody")).rejects.toThrow("no list");
    expect(await fetchKeys(botById("chatgpt-agent")!.keys!)).toHaveLength(1);
    expect(seen.some(path => path.includes("evil"))).toBe(false);
    expect(SOURCES.filter(source => source.kind === "list")).toHaveLength(37);
    expect(SOURCES.filter(source => source.hours !== 24).map(source => source.id)).toEqual(["anthropic-agent"]);
  });
  it("are only asked for when that is switched on", async () => {
    expect(fetchesLists()).toBe(false);
    process.env.BOT_LISTS = " On "; expect(fetchesLists()).toBe(true);
    process.env.BOT_LISTS = "off"; expect(fetchesLists()).toBe(false);
    const back = await hostedOn(); try { expect(fetchesLists()).toBe(true); } finally { await back(); }
  });
  it("are looked at again before a visit counts as unproven, when they hold for an hour only", async () => {
    let asked = 0, text = 'version = 1\n[[services]]\nname = "Claude-Agent"\nipv4_prefixes = ["203.0.113.0/24"]\n';
    await world(async (_, response) => { asked++; await new Promise(done => setTimeout(done, 30)); response.end(text); });
    const agent = BOTS.find(bot => bot.lists?.includes("anthropic-agent"))!, claim = { bot: agent, address: "203.0.113.9", at: Date.now() };
    expect(proveNow(claim)).toBe("failed"); expect(await isListedNow(agent, "203.0.113.9")).toBe(false); expect(asked).toBe(0);
    process.env.BOT_LISTS = "on";
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-24T12:00:00Z") });
    expect(proveNow(claim)).toBeUndefined();
    expect(await Promise.all(Array.from({ length: 5 }, () => prove(claim)))).toEqual(Array(5).fill("list")); expect(asked).toBe(1);
    expect(proveNow(claim)).toBe("list");
    // Somebody else, a little later: the list is fresh enough. Half an hour later it is looked at once more.
    expect(await prove({ ...claim, address: "198.51.100.7" })).toBe("failed"); expect(asked).toBe(1);
    text = text.replace("203.0.113.0/24", "198.51.100.0/24"); vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await prove({ ...claim, address: "198.51.100.7" })).toBe("list"); expect(asked).toBe(2);
    // The block that left holds for a week.
    expect(await prove(claim)).toBe("list");
    // What cannot be read changes nothing, and is not asked for again at once.
    text = "<html>"; vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await prove({ ...claim, address: "192.0.2.1" })).toBe("failed"); expect(await prove({ ...claim, address: "192.0.2.2" })).toBe("failed"); expect(asked).toBe(3);
    expect(await prove(claim)).toBe("list");
  });
  it("have the keys for signatures beside them, and ask again for one that nobody knows", async () => {
    const { directory, cases } = json("web-bot-auth.json"), exa = botById("exauser")!, good = cases.find((one: { name: string; valid: boolean }) => one.valid), at = Date.parse(good.at);
    const request: Signed = { method: good.request.method, url: good.request.url, signature: good.request.headers.signature, signatureInput: good.request.headers["signature-input"], signatureAgent: good.request.headers["signature-agent"] };
    let asked = 0, answer = JSON.stringify({ keys: [{ kty: "OKP", crv: "Ed25519", x: "A".repeat(43) }] });
    await world((_, response) => { asked++; response.end(answer); });
    // Without any keys nobody can tell, and the maker offers no other way.
    expect(await isSigned(exa, request, at)).toBeUndefined(); expect(await prove({ bot: { ...exa, lists: undefined, dns: undefined }, signed: request, at })).toBe("none"); expect(asked).toBe(0);
    process.env.BOT_LISTS = "on";
    expect(await isSigned(exa, request, at)).toBe(false); expect(asked).toBe(1);
    answer = JSON.stringify(directory);
    expect(await isSigned(exa, request, at)).toBe(false); expect(asked).toBe(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
    expect(await isSigned(exa, request, at)).toBe(true); expect(asked).toBe(2);
    expect(await prove({ bot: exa, signed: request, at })).toBe("signature");
    expect(await prove({ bot: exa, signed: { ...request, url: "https://other.example/" }, at })).toBe("failed"); expect(asked).toBe(2);
  });
  it("say how they are, for whoever runs the install", async () => {
    await row({ lists: {}, failing: { mojeek: { since: "2026-12-20T00:00:00.000Z", tried: "2026-12-23T00:00:00.000Z", why: "It answered with 503." } } });
    expect(await listsNow()).toEqual({ fetched: false, oldest: new Date("2026-12-23"), failing: [{ id: "mojeek", since: new Date("2026-12-20"), why: "It answered with 503." }] });
  });
});

describe("the files for this test", () => {
  it("name nobody's key and nobody's address", () => { for (const name of readdirSync(new URL("bots", import.meta.url))) expect(/"d":|fs_(write|read)_\w/.test(read(name)), name).toBe(false); });
});
