import { createECDH, randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { decryptPush, readVapid } from "../lib/push/crypto.ts";
import { MAKERS } from "../lib/push/send.ts";

/** What a browser hands out, and what it has shown since. `answer` lets its service say something else than yes. */
export interface Browser {
  address: { endpoint: string; keys: { p256dh: string; auth: string } };
  shown: { title: string; body: string; navigate: string; tag?: string; icon: string; renotify?: boolean }[];
  /** The headers and the size of what came, also of what was turned away. */ came: { headers: IncomingHttpHeaders; size: number }[];
  answer?: (response: ServerResponse) => void;
}

/**
 * The services of the makers of browsers, made up. This one checks what Google's was seen to check on 23 December 2026, opens
 * each message with the keys of the browser it is for, and answers in the same words.
 */
export async function openPushService(madeFor: string) {
  const browsers = new Map<string, Browser & { privateKey: string }>();
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = Buffer.concat(parts), { headers } = request, say = (status: number, text = "") => response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
    const browser = browsers.get(request.url!), given = readVapid(headers.authorization ?? ""), wanted = browser && new URL(browser.address.endpoint).origin;
    if (!browser) return say(410, "push subscription has unsubscribed or expired.\n");
    browser.came.push({ headers, size: body.length });
    if (browser.answer) return browser.answer(response);
    if (!/^\d+$/.test(headers.ttl as string ?? "")) return say(400, "a TTL header must be provided with a non-negative value.\n");
    if (!["high", "normal", "low", undefined].includes(headers.urgency as string)) return say(400, "invalid urgency header defined. Valid options are: high, normal and low.\n");
    if (headers.topic !== undefined && !/^[\w-]{1,32}$/.test(headers.topic as string)) return say(400, "invalid topic\n");
    if (!headers.authorization) return say(401, "Authorization header must be specified: unauthenticated\n");
    if (!given || given.exp < Date.now() / 1000) return say(403, "permission denied: invalid JWT provided\n");
    if (given.exp > Date.now() / 1000 + 86_400) return say(403, "permission denied: exp claim MUST NOT be more than 24 hours from the time of the request\n");
    if (given.aud !== wanted) return say(403, "permission denied: aud claim in the token MUST include the origin of the push resource URL\n");
    if (!/^(mailto:[^@\s]+@|https:\/\/)/.test(given.sub)) return say(403, "BadJwtToken\n");
    if (given.key !== madeFor) return say(403, "the VAPID credentials in the authorization header do not correspond to the credentials used to create the subscriptions.\n");
    if (body.length > 4_096) return say(400, "binary data passed in the request must be less than 4096 bytes.\n");
    try { browser.shown.push(JSON.parse(decryptPush(body, browser.privateKey, browser.address.keys.auth)).notification); } catch { return say(400, "it cannot be opened\n"); }
    response.writeHead(201, { location: browser.address.endpoint }).end();
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    /** For `__frondsightOutside`: whatever goes to one of the makers comes here instead. */
    instead: (to: URL) => (MAKERS.some(host => (host.startsWith("*.") ? to.hostname.endsWith(host.slice(1)) : to.hostname === host)) ? url : undefined),
    browser(host = "fcm.googleapis.com"): Browser {
      const own = createECDH("prime256v1"), path = `/wp/${randomBytes(24).toString("base64url")}`;
      own.generateKeys();
      const browser = { address: { endpoint: `https://${host}${path}`, keys: { p256dh: own.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") } }, shown: [], came: [], privateKey: own.getPrivateKey("base64url") };
      browsers.set(path, browser);
      return browser;
    },
    close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
