import { QUEUE } from "../snippet.ts";

/** One text for each kind of server, to pass the script and the visits on. `target` is our address with the key of the site. This file knows no secrets, so the page can use it. */
export interface PathGuide { key: string; label: string; file: string; language: string; where: string; note?: string; /** Where the script and the visits are then found on the site. */ src: string; api: string; code: (target: string) => string }
const SRC = { src: "/stats/f.js", api: "/stats/e" };
export const pathTag = (guide: Pick<PathGuide, "src" | "api">, siteId: string) => `<script>${QUEUE}</script>\n<script defer src="${guide.src}" data-site="${siteId}" data-api="${guide.api}"></script>`;

/** The part that is the same wherever Request and Response are known. */
const pass = (target: string, typed: boolean) => `const TARGET = "${target}";

/** Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie. */
async function pass(request${typed ? ": Request" : ""}, file${typed ? "?: string" : ""}, address${typed ? "?: string | null" : ""}) {
  if (file !== "f.js" && file !== "e") return new Response(null, { status: 404 });
  const visit = request.method === "POST";
  if ((file === "e") !== visit) return new Response(null, { status: 405 });
  const body = visit ? await request.text() : undefined;
  if (body && body.length > 16_384) return new Response(null, { status: 413 });
  const answer = await fetch(TARGET + "/" + file, {
    method: visit ? "POST" : "GET",
    signal: AbortSignal.timeout(5_000),
    headers: {
      "content-type": "text/plain",
      "user-agent": request.headers.get("user-agent") ?? "",
      "x-frondsight-address": address ?? "",
    },
    body,
  });
  return new Response(visit ? null : answer.body, {
    status: answer.status,
    headers: {
      "content-type": visit ? "text/plain" : "text/javascript; charset=utf-8",
      "cache-control": visit ? "no-store" : "public, max-age=3600",
    },
  });
}
`;
const PROXIES = "const PROXIES = Math.max(1, Number(process.env.FRONDSIGHT_PROXIES ?? 1) || 1);";
const FIRST = 'request.headers.get("x-forwarded-for")?.split(",").at(-PROXIES)?.trim()', LAST = 'new URL(request.url).pathname.split("/").pop()';
const COSTS = "Each visit is also a request at your host, which can cost something there.";
const host = (target: string) => new URL(target).host;

export const PATH_GUIDES: PathGuide[] = [
  {
    key: "next", label: "Next.js", file: "app/stats/[file]/route.ts", language: "ts", where: "As a new file. In a project with a src folder it belongs into src/app.", ...SRC,
    note: `If proxy.ts or middleware.ts asks people to sign in, leave /stats out of it. Set FRONDSIGHT_PROXIES=2 if another proxy such as Cloudflare stands in front. ${COSTS}`,
    code: target => `${PROXIES}\n${pass(target, true)}
const handle = async (request: Request, { params }: { params: Promise<{ file: string }> }) =>
  pass(request, (await params).file, ${FIRST});
export { handle as GET, handle as POST };`,
  },
  {
    key: "node", label: "Express", file: "server.js", language: "js", where: "Where your app gets its routes, before a route that answers everything else.", ...SRC,
    note: 'Behind a proxy of your own, Express needs app.set("trust proxy", 1). Without it everybody looks like that proxy.',
    code: target => `const TARGET = "${target}";

app.all("/stats/:file", express.text({ type: "*/*", limit: "16kb" }), async (request, response) => {
  const { file } = request.params;
  if (file !== "f.js" && file !== "e") return response.sendStatus(404);
  const visit = request.method === "POST";
  const answer = await fetch(TARGET + "/" + file, {
    method: visit ? "POST" : "GET",
    headers: {
      "content-type": "text/plain",
      "user-agent": request.get("user-agent") ?? "",
      "x-frondsight-address": request.ip ?? "",
    },
    body: visit ? request.body : undefined,
  });
  response.status(answer.status).set("cache-control", visit ? "no-store" : "public, max-age=3600");
  response.type(visit ? "text" : "js").send(await answer.text());
});`,
  },
  {
    key: "nginx", label: "Nginx", file: "In the server block of your site", language: "nginx", where: "Then run nginx -t and reload Nginx.", ...SRC,
    note: "Behind Cloudflare or another proxy, tell Nginx how to find the address of the visitor, with set_real_ip_from and real_ip_header.",
    code: target => ["f.js", "e"].map(file => `location = /stats/${file} {
    proxy_pass ${target}/${file};
    proxy_ssl_server_name on;
    proxy_set_header Host ${host(target)};
    proxy_set_header X-Frondsight-Address $remote_addr;
    proxy_set_header X-Forwarded-For "";
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
}`).join("\n"),
  },
  {
    key: "caddy", label: "Caddy", file: "Caddyfile", language: "text", where: "In the block of your site. Then reload Caddy.", ...SRC,
    note: "Behind Cloudflare or another proxy, name it under trusted_proxies in the global options.",
    code: target => `handle /stats/* {
    @passed path /stats/f.js /stats/e
    handle @passed {
        uri replace /stats/ /p/${target.split("/p/")[1]}/
        reverse_proxy ${new URL(target).origin} {
            header_up Host ${host(target)}
            header_up X-Frondsight-Address {client_ip}
            header_up -Cookie
            header_up -Authorization
        }
    }
    respond 404
}`,
  },
  {
    key: "apache", label: "Apache", file: "In the VirtualHost of your site", language: "text", where: "Switch on the modules with a2enmod proxy proxy_http ssl headers, then reload Apache.", ...SRC,
    note: "This does not work in .htaccess. When you can only change that, take PHP. Behind another proxy, use mod_remoteip.",
    code: target => `SSLProxyEngine on
<LocationMatch "^/stats/(f\\.js|e)$">
    RequestHeader set X-Frondsight-Address "expr=%{REMOTE_ADDR}"
    RequestHeader unset Cookie
    RequestHeader unset Authorization
</LocationMatch>
ProxyPass "/stats/f.js" "${target}/f.js"
ProxyPass "/stats/e" "${target}/e"`,
  },
  {
    key: "php", label: "PHP or WordPress", file: "stats.php", language: "php", where: "As a new file in the folder of your website, beside index.php.", src: "/stats.php", api: "/stats.php",
    note: "It needs the extension curl, which nearly every host has. Behind Cloudflare, write HTTP_CF_CONNECTING_IP in place of REMOTE_ADDR.",
    code: target => `<?php
const TARGET = '${target}';

$visit = $_SERVER['REQUEST_METHOD'] === 'POST';
$call = curl_init(TARGET . ($visit ? '/e' : '/f.js'));
curl_setopt_array($call, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 5,
    CURLOPT_USERAGENT => $_SERVER['HTTP_USER_AGENT'] ?? '',
    CURLOPT_HTTPHEADER => ['Content-Type: text/plain', 'X-Frondsight-Address: ' . $_SERVER['REMOTE_ADDR']],
]);
if ($visit) curl_setopt($call, CURLOPT_POSTFIELDS, file_get_contents('php://input'));
$answer = curl_exec($call);

http_response_code(curl_getinfo($call, CURLINFO_HTTP_CODE) ?: 502);
header('Content-Type: ' . ($visit ? 'text/plain' : 'text/javascript; charset=utf-8'));
header('Cache-Control: ' . ($visit ? 'no-store' : 'public, max-age=3600'));
if (!$visit) echo $answer;`,
  },
  {
    key: "cloudflare", label: "Cloudflare Workers", file: "src/index.js", language: "js", where: "In a Worker of its own, with the route www.example.com/stats/* for your address.", ...SRC, note: COSTS,
    code: target => `${pass(target, false)}
export default {
  fetch: request => pass(request, ${LAST}, request.headers.get("cf-connecting-ip")),
};`,
  },
  {
    key: "netlify", label: "Netlify", file: "netlify/functions/stats.mjs", language: "js", where: "As a new file.", ...SRC, note: COSTS,
    code: target => `${pass(target, false)}
export default (request, context) => pass(request, context.params.file, context.ip);
export const config = { path: "/stats/:file" };`,
  },
  {
    key: "vercel", label: "Vercel, without Next.js", file: "api/stats/[file].js", language: "js", where: "As a new file.", src: "/api/stats/f.js", api: "/api/stats/e", note: COSTS,
    code: target => `${PROXIES}\n${pass(target, false)}
const handle = request => pass(request, ${LAST}, ${FIRST});
export { handle as GET, handle as POST };`,
  },
  {
    key: "nuxt", label: "Nuxt", file: "server/routes/stats/[file].ts", language: "ts", where: "As a new file.", ...SRC, note: "It needs a server, so it does not work after nuxt generate.",
    code: target => `${pass(target, true)}
export default defineEventHandler(event =>
  pass(toWebRequest(event), getRouterParam(event, "file"), getRequestIP(event, { xForwardedFor: true })));`,
  },
  {
    key: "svelte", label: "SvelteKit", file: "src/routes/stats/[file]/+server.ts", language: "ts", where: "As a new file.", ...SRC, note: "It needs a server, so it does not work with adapter-static.",
    code: target => `import type { RequestHandler } from "./$types";

${pass(target, true)}
const handle: RequestHandler = ({ request, params, getClientAddress }) => pass(request, params.file, getClientAddress());
export { handle as GET, handle as POST };`,
  },
  {
    key: "astro", label: "Astro", file: "src/pages/stats/[file].ts", language: "ts", where: "As a new file.", ...SRC, note: "It needs an adapter for a server, such as Node, Netlify or Vercel.",
    code: target => `import type { APIRoute } from "astro";

export const prerender = false;
${pass(target, true)}
const handle: APIRoute = ({ request, params, clientAddress }) => pass(request, params.file, clientAddress);
export { handle as GET, handle as POST };`,
  },
  {
    key: "router", label: "React Router or Remix", file: "app/routes/stats.$file.ts", language: "ts", where: "As a new file. When your routes stand in app/routes.ts, add route(\"stats/:file\", \"routes/stats.$file.ts\") there.", ...SRC,
    code: target => `${PROXIES}\n${pass(target, true)}
const handle = ({ request, params }: { request: Request; params: { file?: string } }) =>
  pass(request, params.file, ${FIRST});
export { handle as loader, handle as action };`,
  },
];

/** Hardened Next.js App Router first-party proxy supporting both a Marketing site and its paired Portal site. */
export function unifiedNextProxy({
  marketingSiteId,
  productSiteId,
  marketingTarget,
  productTarget,
}: {
  marketingSiteId: string;
  productSiteId: string;
  marketingTarget: string;
  productTarget: string;
}): string {
  return `${PROXIES}
const TARGETS: Record<string, string> = {
  ${JSON.stringify(marketingSiteId)}: ${JSON.stringify(marketingTarget)},
  ${JSON.stringify(productSiteId)}: ${JSON.stringify(productTarget)},
};
const SCRIPT_TARGET = ${JSON.stringify(marketingTarget)};

async function pass(request: Request, file?: string, address?: string | null) {
  if (file !== "f.js" && file !== "e") return new Response(null, { status: 404 });
  const visit = request.method === "POST";
  if ((file === "e") !== visit) return new Response(null, { status: 405 });
  const body = visit ? await request.text() : undefined;
  if (body && body.length > 16_384) return new Response(null, { status: 413 });

  let target = SCRIPT_TARGET;
  if (visit) {
    let siteId = new URL(request.url).searchParams.get("s") ?? "";
    if (!siteId && body) {
      try { const parsed = JSON.parse(body) as { s?: unknown }; if (typeof parsed?.s === "string") siteId = parsed.s; } catch { /* invalid json */ }
    }
    target = TARGETS[siteId] ?? "";
    if (!target) return new Response(null, { status: 404 });
  }

  const answer = await fetch(target + "/" + file, {
    method: visit ? "POST" : "GET",
    signal: AbortSignal.timeout(5_000),
    headers: {
      "content-type": "text/plain",
      "user-agent": request.headers.get("user-agent") ?? "",
      "x-frondsight-address": address ?? "",
    },
    body,
  });
  return new Response(visit ? null : answer.body, {
    status: answer.status,
    headers: {
      "content-type": visit ? "text/plain" : "text/javascript; charset=utf-8",
      "cache-control": visit ? "no-store" : "public, max-age=3600",
    },
  });
}

const handle = async (request: Request, { params }: { params: Promise<{ file: string }> }) =>
  pass(request, (await params).file, ${FIRST});
export { handle as GET, handle as POST };`;
}
