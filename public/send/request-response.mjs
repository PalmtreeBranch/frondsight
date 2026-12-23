// Tells FrondSight about visits of bots, for every server that works with Request and Response: Hono, Bun, Deno, SvelteKit, Astro, Remix. Save it as frondsight-bots.mjs.
// Call reportBot(request, response, { ip }) when the answer is ready. It never throws and nobody waits for it.
//   Hono       app.use(async (c, next) => { await next(); reportBot(c.req.raw, c.res, { ip: getConnInfo(c).remote.address }); });
//   Bun        fetch: async (request, server) => { const response = await handle(request); reportBot(request, response, { ip: server.requestIP(request)?.address }); return response; }
//   Deno       Deno.serve(async (request, info) => { const response = await handle(request); reportBot(request, response, { ip: info.remoteAddr.hostname }); return response; });
//   SvelteKit  export const handle = async ({ event, resolve }) => { const response = await resolve(event); reportBot(event.request, response, { ip: event.getClientAddress() }); return response; };
//   Astro      export const onRequest = async (context, next) => { const response = await next(); reportBot(context.request, response, { ip: context.clientAddress }); return response; };
// `ip` is the address of the visitor. Behind a proxy leave it out and say in `proxies` how many there are: then it is read from X-Forwarded-For.
// Where the program stops after the answer, as on most platforms for functions, hand over their waitUntil: reportBot(request, response, { waitUntil: promise => context.waitUntil(promise) }).
// Settings of the server: FRONDSIGHT_URL, such as https://analytics.example.com, and FRONDSIGHT_BOTS_KEY, or `url` and `key` here.
const BOTS = /http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp\//i;

export function reportBot(request, response, { ip, proxies = 1, waitUntil = () => {}, url = globalThis.process?.env?.FRONDSIGHT_URL, key = globalThis.process?.env?.FRONDSIGHT_BOTS_KEY } = {}) {
  const h = request.headers, ua = h.get("user-agent") ?? "";
  if (!url || !key || (!BOTS.test(ua) && !h.has("signature-agent"))) return;
  const address = new URL(request.url), host = h.get("x-forwarded-host")?.split(",")[0].trim() ?? address.host, protocol = h.get("x-forwarded-proto")?.split(",")[0].trim() ?? address.protocol.slice(0, -1);
  waitUntil(fetch(`${url}/api/v1/crawls`, {
    method: "POST", signal: AbortSignal.timeout(5_000), headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      url: `${protocol}://${host}${address.pathname}`, method: request.method, status: response?.status, ua, ip: ip ?? h.get("x-forwarded-for")?.split(",").at(-proxies)?.trim(), time: new Date().toISOString(),
      signature: h.get("signature"), signatureInput: h.get("signature-input"), signatureAgent: h.get("signature-agent"),
    }),
  }).catch(() => {}));
}
