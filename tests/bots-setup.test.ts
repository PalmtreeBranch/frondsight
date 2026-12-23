import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { BOTS, CLASSES, LISTS } from "../lib/bots/data.ts";
import { proveNow } from "../lib/bots/proof.ts";
import { publicBot, PUBLIC_BOTS, PUBLIC_COUNTS, ROBOTS_ONLY, UNNAMED } from "../lib/bots/public.ts";
import { BOT_GUIDES, botPrompt, pieces, PROXY_HELP, testCommand, WHICH, type BotGuide, type Place } from "../lib/bots/setup.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), people = JSON.parse(read("tests/bots/people.json")) as string[];
const place: Place = { origin: "https://analytics.example.com", key: "YOUR_KEY", site: "https://example.com" };
const steps = (guide: BotGuide) => guide.ways.flatMap(way => way.steps), all = BOT_GUIDES.flatMap(steps);

/** A guide as it stands in docs/bots.md. */
const written = (guide: BotGuide) => [
  `### ${guide.label}`, guide.where,
  ...guide.ways.flatMap(way => [
    ...(way.title ? [`**${way.title}.**${way.text ? ` ${way.text}` : ""}`] : []),
    way.steps.map((step, i) => `${i + 1}. ${step.text}${step.code ? `\n\n${[`\`\`\`${step.language}`, ...step.code(place).split("\n"), "```"].map(line => line && `   ${line}`).join("\n")}\n` : ""}`).join("\n").trimEnd(),
  ]),
  guide.notes.map(note => `- ${note}`).join("\n"),
].join("\n\n");

describe("the guides", () => {
  const docs = read("docs/bots.md"), files = readdirSync(new URL("../public/send", import.meta.url));

  /** What stands below a title, up to the next one. */
  const section = (title: string) => { const from = docs.indexOf(`### ${title}\n`), end = docs.slice(from + 4).search(/^##+ /m); return docs.slice(from, from + 4 + end).trimEnd(); };

  it.each(BOT_GUIDES.map(guide => [guide.key, guide] as const))("stand in docs/bots.md word for word: %s", (_, guide) => { expect(section(guide.label)).toBe(written(guide)); });
  it("are in the same order there, with a link to each, and the sentence above them", () => {
    expect([...docs.matchAll(/^### (.+)$/gm)].map(match => match[1])).toEqual(BOT_GUIDES.map(guide => guide.label));
    expect([...docs.match(/^\[Cloudflare\].*$/m)![0].matchAll(/\[([^\]]+)\]/g)].map(match => match[1])).toEqual(BOT_GUIDES.map(guide => guide.label));
    expect([docs.includes(WHICH), docs.includes(testCommand(place.site))]).toEqual([true, true]);
  });
  it("use every file that we serve, and none that is not there", () => {
    const named = new Set(all.flatMap(step => (step.code?.(place) ?? "").match(/(?<=\/send\/)[\w.-]+/g) ?? []).concat(all.flatMap(step => step.send ?? [])));
    expect([...named].sort()).toEqual(files.sort());
    for (const step of all) if (step.send && step.language === "bash") expect(step.code!(place)).toContain(`${place.origin}/send/${step.send}`);
  });
  it("save each file under the name that stands at its top", () => {
    for (const step of all) {
      const [, to, send] = step.code?.(place).match(/curl -fsSo (\S+) \S+\/send\/(\S+)/) ?? [];
      // A Worker is pasted, and ours beside another proxy.ts has the name that the third line gives it.
      if (send && send !== "cloudflare-worker.js") expect(read(`public/send/${send}`).split("\n").slice(0, 8).join("\n"), send).toContain(to);
    }
  });
  it("fill in the address, the key and the site, and name no setting that a file does not read", () => {
    const own = { origin: "https://stats.example.org", key: "fs_write_abc", site: "https://shop.example.org" }, text = all.map(step => step.code?.(own) ?? "").join("\n");
    expect(text).not.toMatch(/example\.com(?!\|)|YOUR_KEY|undefined/);
    const settings = new Set([...`${text}\n${JSON.stringify(PROXY_HELP)}\n${botPrompt(own)}\n${docs}`.matchAll(/FRONDSIGHT_[A-Z_]+/g)].map(match => match[0])), code = files.map(name => read(`public/send/${name}`)).join("\n");
    expect([...settings].sort()).toEqual(["FRONDSIGHT_BOTS_KEY", "FRONDSIGHT_PROXIES", "FRONDSIGHT_URL"]);
    for (const name of settings) expect(code).toContain(name);
  });
  it("give Caddy the same lines as the file", () => {
    const [step] = steps(BOT_GUIDES.find(guide => guide.key === "caddy")!), plain = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean).join("\n");
    expect(plain(read("public/send/Caddyfile"))).toContain(plain(step.code!(place)));
  });
  it("hold code and the words of a screen apart from the text", () => {
    expect(pieces("Press **Add `x`** in `a.ts`, or **Go**.")).toEqual([{ as: "text", text: "Press " }, { as: "strong", text: "Add `x`" }, { as: "text", text: " in " }, { as: "code", text: "a.ts" }, { as: "text", text: ", or " }, { as: "strong", text: "Go" }, { as: "text", text: "." }]);
    const texts = [WHICH, PROXY_HELP.text, ...PROXY_HELP.fixes.map(fix => fix.text), ...BOT_GUIDES.flatMap(guide => [guide.where, ...guide.notes, ...guide.ways.flatMap(way => [way.title ?? "", way.text ?? "", ...way.steps.map(step => step.text)])])];
    for (const text of texts) expect(pieces(text).filter(piece => piece.as === "text").map(piece => piece.text).join(""), text).not.toMatch(/[`*_]/);
  });
  it("never put the key where it could end up in the code", () => {
    expect(botPrompt({ ...place, key: "fs_write_secret" } as Place)).not.toContain("fs_write");
    expect(botPrompt(place)).toContain(testCommand(place.site));
    for (const send of botPrompt(place).matchAll(/\/send\/(\S+)/g)) expect(files).toContain(send[1]);
  });
});

describe("commands that switch something on", () => {
  const run = promisify(execFile), text = (key: string, place: Place) => BOT_GUIDES.find(guide => guide.key === key)!.ways.flatMap(way => way.steps).find(step => /curl -X POST/.test(step.code?.(place) ?? ""))!.code!(place);
  /** Runs a command as somebody would paste it, with our own server in place of both ends. */
  async function posted(command: string) {
    let got: { url: string; key?: string; type?: string; body: string } | undefined;
    const server = createServer(async (request, response) => {
      if (request.method === "GET") return void response.end(read(`public${request.url}`));
      let body = ""; for await (const piece of request) body += piece;
      got = { url: request.url!, key: request.headers.authorization, type: request.headers["content-type"], body }; response.end("{}");
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try { await run("bash", ["-c", command.replace("https://stats.example.org/send", `${here}/send`).replace(/https:\/\/api\.[^/"]+/, here)]); } finally { server.closeAllConnections(); server.close(); }
    return { ...got!, sent: JSON.parse(got!.body) };
  }
  const own: Place = { origin: "https://stats.example.org", key: "fs_write_Ab-_9", site: "https://shop.example.org" };

  it("reach Cloudflare filled in", async () => {
    const { url, key, type, sent, body } = await posted(text("cloudflare", own));
    expect([url, key, type]).toEqual(["/client/v4/zones/ZONE_ID/logpush/jobs", "Bearer CLOUDFLARE_TOKEN", "application/json"]);
    expect(sent).toMatchObject({ enabled: true, destination_conf: "https://stats.example.org/api/v1/crawls?header_Authorization=Bearer%20fs_write_Ab-_9" });
    // The same as the endpoint that the form asks for, and the filter came through whole.
    expect(steps(BOT_GUIDES[0]).some(step => step.code?.(own) === sent.destination_conf)).toBe(true);
    expect(JSON.parse(sent.filter).where.or).toHaveLength(10); expect(body).not.toMatch(/\.\.\.|example\.com/);
  });
  it("reach Vercel filled in", async () => {
    const { url, key, sent, body } = await posted(text("vercel", own));
    expect([url, key]).toEqual(["/v1/drains?teamId=TEAM_ID", "Bearer VERCEL_TOKEN"]);
    expect(sent).toMatchObject({ projectIds: ["PROJECT_ID"], delivery: { endpoint: "https://stats.example.org/api/v1/crawls", headers: { Authorization: "Bearer fs_write_Ab-_9" } } });
    expect(sent.filter).toEqual(JSON.parse(read("public/send/vercel-drain.json")).filter); expect(body).not.toMatch(/example\.com|prj_/);
  });
});

describe("the public list", () => {
  it("has every bot once, with a maker, a reason and a word about its proof", () => {
    expect(PUBLIC_BOTS.map(bot => bot.id)).toEqual(BOTS.map(bot => bot.id)); expect(new Set(PUBLIC_BOTS.map(bot => bot.id)).size).toBe(144);
    expect(Object.values(PUBLIC_COUNTS).reduce((sum, count) => sum + count, 0)).toBe(144); expect(Object.keys(PUBLIC_COUNTS)).toEqual(Object.keys(CLASSES));
    for (const bot of PUBLIC_BOTS) {
      expect(bot.id).toMatch(/^[a-z0-9-]+$/); expect([bot.company, bot.companyId, bot.name, bot.does].every(Boolean), bot.id).toBe(true);
      // It says "no way" exactly where the way in says "none".
      expect(bot.notes.some(note => /^There is no way to prove it/.test(note)), bot.id).toBe(proveNow({ bot: BOTS.find(one => one.id === bot.id)!, at: 0 }) === "none"); expect(bot.notes.length || bot.proofs.length, bot.id).toBeTruthy();
      for (const link of [...bot.proofs.flatMap(proof => proof.links), ...(bot.source ? [bot.source] : [])]) expect(URL.parse(link)?.protocol, link).toBe("https:");
    }
    expect(publicBot("gptbot")).toMatchObject({ company: "OpenAI", companyId: "openai", class: "training", proofs: [{ by: "list", links: ["https://openai.com/gptbot.json"] }] }); expect(publicBot("nobody")).toBeUndefined();
  });
  it("does not say that a maker publishes what it does not", () => {
    for (const { id, lists, dns, dnsDocumented, official } of BOTS) {
      const text = JSON.stringify(publicBot(id)!), kept = (lists ?? []).map(list => LISTS[list]);
      expect(/publishes the addresses/.test(text), id).toBe(kept.some(list => "url" in list));
      if (kept.length && kept.every(list => "basis" in list && list.basis === "registry")) expect(text).toContain("publishes no list of addresses");
      expect(/it was so when we looked/.test(text), id).toBe(!!dns && dnsDocumented === false);
      expect(/We found the name on no page/.test(text), id).toBe(official === false);
    }
  });
  it("says how to keep a bot out, by its own name and nobody else's", () => {
    for (const bot of PUBLIC_BOTS) {
      const { robots, nginx } = bot.keepOut, rule = nginx?.match(/^if \(\$http_user_agent ~\* "(.+)"\) \{ return 403; \}$/)?.[1];
      if (!bot.names.length) { expect([bot.id, robots, nginx]).toEqual(["chatgpt-agent", null, null]); continue; }
      const refuses = new RegExp(rule!, "i");
      expect(bot.names.every(name => refuses.test(`Mozilla/5.0 (compatible; ${name}`)), bot.id).toBe(true); if (bot.agent) expect(refuses.test(bot.agent), bot.id).toBe(true);
      expect(people.filter(agent => refuses.test(agent)), bot.id).toEqual([]);
      if (robots) expect(robots).toMatch(/^(User-agent: [A-Za-z0-9_-]+\n)+Disallow: \/$/);
    }
    // One that says itself that it does not follow robots.txt is not promised to.
    expect(publicBot("perplexity-user")!.keepOut.robotsText).toBe("robots.txt is a request, and it is up to the bot to follow it. Perplexity says that it generally ignores robots.txt.");
    expect(publicBot("gptbot")!.keepOut.robotsText).toBe("robots.txt is a request, and it is up to the bot to follow it.");
  });
  it("names what is no bot, and whom nobody can recognise", () => {
    const names = new Set(BOTS.flatMap(bot => bot.match));
    expect(ROBOTS_ONLY.map(one => one.token).filter(token => names.has(token))).toEqual([]);
    const docs = read("docs/bots.md");
    expect(ROBOTS_ONLY.filter(({ token }) => !docs.includes(`\`${token}\``))).toEqual([]);
    expect(UNNAMED.filter(({ company, what }) => !docs.includes(company) && !docs.includes(what))).toEqual([]);
  });
});
