// Tells FrondSight about visits of bots, as a Worker in front of a site. Only where a Logpush job is not wanted: a Worker runs for every request, those of people too.
// Give it the route example.com/* with "Fail open", the variable FRONDSIGHT_URL, such as https://analytics.example.com, and the secret FRONDSIGHT_BOTS_KEY.
const BOTS = /http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp\//i;

export default {
  async fetch(request, env, context) {
    context.passThroughOnException();
    const response = await fetch(request), h = request.headers, ua = h.get("user-agent") ?? "";
    if (BOTS.test(ua) || h.has("signature-agent")) context.waitUntil(fetch(`${env.FRONDSIGHT_URL}/api/v1/crawls`, {
      method: "POST", headers: { authorization: `Bearer ${env.FRONDSIGHT_BOTS_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        id: h.get("cf-ray"), url: request.url.split("?")[0], method: request.method, status: response.status, ua, ip: h.get("cf-connecting-ip"), time: new Date().toISOString(),
        signature: h.get("signature"), signatureInput: h.get("signature-input"), signatureAgent: h.get("signature-agent"),
      }),
    }).catch(() => {}));
    return response;
  },
};
