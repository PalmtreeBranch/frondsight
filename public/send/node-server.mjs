// Tells FrondSight about visits of bots, for every server that runs on Node's own http module: Express, Fastify, Koa, Nest, Nuxt, Hono on Node, "next start". Node 18 or newer.
// Save it as frondsight-bots.mjs and import it in the first line of the server:   import "./frondsight-bots.mjs";
// or leave the code alone:   node --import ./frondsight-bots.mjs server.js
// "next start" on a server of your own: load it in instrumentation.ts, and have no proxy.ts that reports as well, or each visit counts twice:
//   export async function register() { if (process.env.NEXT_RUNTIME === "nodejs") await import("./frondsight-bots.mjs"); }
// Settings of the server: FRONDSIGHT_URL, such as https://analytics.example.com, and FRONDSIGHT_BOTS_KEY.
import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";

// How many proxies stand in front of this server, 0 for none. With a number that is too large, anybody can write an address into X-Forwarded-For and pass for a real bot.
const PROXIES = Number(process.env.FRONDSIGHT_PROXIES ?? 1);
const BOTS = /http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp\//i;
const { FRONDSIGHT_URL: address, FRONDSIGHT_BOTS_KEY: key } = process.env;
let waiting = [], timer, said;
const say = text => { if (said !== text) console.warn(`[frondsight] Visits of bots are not counted: ${text}`); said = text; };

// Two seconds after the first one all go out together. While FrondSight is away, 5,000 of them wait.
async function send() {
  const visits = waiting.splice(0, 500);
  let again = waiting.length ? 0 : 2_000;
  try {
    const { status } = await fetch(`${address}/api/v1/crawls`, { method: "POST", signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${key}`, "content-type": "application/x-ndjson" }, body: visits.join("\n") });
    if (status === 429 || status >= 500) throw new Error(`FrondSight answered with ${status}.`);
    if (status >= 400) say(`FrondSight answered with ${status}. Look at FRONDSIGHT_URL and FRONDSIGHT_BOTS_KEY.`); else said = undefined;
  } catch (error) { say(error.message); waiting = [...visits, ...waiting]; again = 30_000; }
  timer = waiting.length ? setTimeout(send, again).unref() : undefined;
}

if (!address || !key) say("FRONDSIGHT_URL or FRONDSIGHT_BOTS_KEY is not set.");
else if (!globalThis.__frondsightBots) {
  globalThis.__frondsightBots = true;
  // The address as it came: many frameworks shorten request.url while they work.
  const asked = new WeakMap(), first = value => value?.split(",")[0].trim();
  subscribe("http.server.request.start", ({ request }) => { if (BOTS.test(request.headers["user-agent"] ?? "") || request.headers["signature-agent"]) asked.set(request, request.url.split("?")[0]); });
  subscribe("http.server.response.finish", ({ request, response }) => {
    const h = request.headers, path = asked.get(request);
    if (path === undefined || waiting.length >= 5_000) return;
    waiting.push(JSON.stringify({
      id: randomUUID(), url: `${first(h["x-forwarded-proto"]) ?? "http"}://${h.host}${path}`, method: request.method, status: response.statusCode, ua: h["user-agent"] ?? "",
      ip: (PROXIES > 0 && h["x-forwarded-for"]?.split(",").at(-PROXIES)?.trim()) || request.socket.remoteAddress, time: new Date().toISOString(),
      signature: h.signature, signatureInput: h["signature-input"], signatureAgent: h["signature-agent"],
    }));
    timer ??= setTimeout(send, 2_000).unref();
  });
}
