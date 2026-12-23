// Tells FrondSight about visits of bots, for Netlify. Save it as netlify/edge-functions/frondsight-bots.js. Netlify starts it only for what it holds to be an AI agent or a crawler.
// Settings of the site: FRONDSIGHT_URL, such as https://analytics.example.com, and FRONDSIGHT_BOTS_KEY.
export default async (request, context) => {
  const response = await context.next(), h = request.headers;
  context.waitUntil(fetch(`${Netlify.env.get("FRONDSIGHT_URL")}/api/v1/crawls`, {
    method: "POST", headers: { authorization: `Bearer ${Netlify.env.get("FRONDSIGHT_BOTS_KEY")}`, "content-type": "application/json" },
    body: JSON.stringify({
      url: request.url.split("?")[0], method: request.method, status: response.status, ua: h.get("user-agent"), ip: context.ip, time: new Date().toISOString(),
      signature: h.get("signature"), signatureInput: h.get("signature-input"), signatureAgent: h.get("signature-agent"),
    }),
  }).catch(() => {}));
  return response;
};

export const config = {
  path: "/*", excludedPath: ["/*.css", "/*.js", "/*.png", "/*.jpg", "/*.svg", "/*.woff2"], header: { "netlify-agent-category": "(ai-agent|crawler)" },
  // Or a mistake in here would show the bot an error instead of the site.
  onError: "bypass",
};
