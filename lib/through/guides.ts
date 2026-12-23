import { QUEUE } from "../snippet.ts";

/**
 * One text for each kind of server, to pass the script and the visits on. `target` is our address with the key of the site. This file
 * knows no secrets, so the page can use it. Whatever happens here, the site of a customer goes on: each text gives up after five
 * seconds, answers 502 when nobody is there, and lets no browser keep an answer that was not the script.
 */
export interface PathGuide {
  key: string; label: string; file: string; language: string; where: string; note?: string;
  /** What to do when the address of the visitor does not arrive, and when the server turns visits away. */ blind?: string; refused?: string;
  /** A second place that needs a line, such as the list of addresses. */ also?: { file: string; language: string; where: string; code: string };
  /** What it ran in before anybody was asked to copy it. */ tried?: string;
  /** Every visit is then a request at a host that counts them. */ metered?: true;
  /** Where the script and the visits are found on the site. */ src: string; api: string;
  code: (target: string) => string;
}
const SRC = { src: "/stats/f.js", api: "/stats/e" };
export const pathTag = (guide: Pick<PathGuide, "src" | "api">, siteId: string) => `<script>${QUEUE}</script>\n<script defer src="${guide.src}" data-site="${siteId}" data-api="${guide.api}"></script>`;

/** The part that is the same wherever Request and Response are known. */
const pass = (target: string, typed: boolean) => `const FRONDSIGHT = "${target}";

/** Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie. */
async function pass(request${typed ? ": Request" : ""}, file${typed ? "?: string" : ""}, address${typed ? "?: string | null" : ""}) {
  if (file !== "f.js" && file !== "e") return new Response(null, { status: 404 });
  const visit = request.method === "POST";
  const answer = await fetch(FRONDSIGHT + "/" + file, {
    method: visit ? "POST" : "GET",
    headers: {
      "content-type": "text/plain",
      "user-agent": request.headers.get("user-agent") ?? "",
      "x-frondsight-address": address ?? "",
    },
    body: visit ? await request.text() : undefined,
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  const script = !visit && answer?.ok;
  return new Response(script ? await answer.text() : null, {
    status: answer?.status ?? 502,
    headers: {
      "content-type": script ? "text/javascript; charset=utf-8" : "text/plain",
      "cache-control": script ? "public, max-age=3600" : "no-store",
    },
  });
}
`;
/** The first address in the list is the visitor's, however many proxies stand in between. Somebody who writes one in changes only who they are themselves. */
const FIRST = 'request.headers.get("x-forwarded-for")?.split(",")[0].trim()';
const host = (target: string) => new URL(target).host;
/** The same for Python, with nothing to install. It is written into files of theirs, so its names are not ones that they use themselves. */
const python = (target: string) => `FRONDSIGHT = "${target}"


def pass_on(file, body, browser, address):
    """Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie."""
    headers = {"Content-Type": "text/plain", "User-Agent": browser, "X-Frondsight-Address": address}
    try:
        call = urllib.request.Request(f"{FRONDSIGHT}/{file}", body, headers)
        with urllib.request.urlopen(call, timeout=5) as answer:
            text, status = answer.read(), answer.status
    except urllib.error.HTTPError as refused:
        text, status = b"", refused.code
    except (OSError, http.client.HTTPException):
        text, status = b"", 502
    if status == 200 and body is None:
        return text, status, {"Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=3600"}
    return b"", status, {"Content-Type": "text/plain", "Cache-Control": "no-store"}`;
const PYTHON = `import http.client
import urllib.error
import urllib.request`;

export const PATH_GUIDES: PathGuide[] = [
  {
    key: "apache", label: "Apache", file: "In the VirtualHost of your site", language: "text", where: "Switch on the modules with a2enmod proxy proxy_http ssl headers, then reload Apache.", ...SRC,
    blind: "Behind Cloudflare or another proxy, tell Apache how to find the address of the visitor, with mod_remoteip.",
    note: "This does not work in .htaccess. When you can only change that, take PHP. On Red Hat, Fedora and Amazon Linux the list of certificates is /etc/pki/tls/certs/ca-bundle.crt.",
    tried: "Tried with Apache 2.4.",
    code: target => `SSLProxyEngine on
SSLProxyVerify require
SSLProxyVerifyDepth 4
SSLProxyCACertificateFile /etc/ssl/certs/ca-certificates.crt
<LocationMatch "^/stats/(f\\.js|e)$">
    RequestHeader set X-Frondsight-Address "expr=%{REMOTE_ADDR}"
    RequestHeader unset Cookie
    RequestHeader unset Authorization
    RequestHeader unset Referer
    Header unset Set-Cookie
</LocationMatch>
ProxyPass "/stats/f.js" "${target}/f.js" connectiontimeout=3 timeout=5 retry=0
ProxyPass "/stats/e" "${target}/e" connectiontimeout=3 timeout=5 retry=0`,
  },
  {
    key: "astro", label: "Astro", file: "src/pages/stats/[file].ts", language: "ts", where: "As a new file.", ...SRC,
    note: "It needs an adapter for a server, such as Node, Netlify or Vercel.",
    refused: "When visits are answered with 403, name your site under security.allowedDomains.",
    tried: "Tried with Astro 7 and its adapter for Node.",
    code: target => `import type { APIRoute } from "astro";

export const prerender = false;
${pass(target, true)}
const handle: APIRoute = ({ request, params, clientAddress }) =>
  pass(request, params.file, ${FIRST} || clientAddress);
export { handle as GET, handle as POST };`,
  },
  {
    key: "caddy", label: "Caddy", file: "Caddyfile", language: "text", where: "In the block of your site. Then reload Caddy.", ...SRC,
    blind: "Behind Cloudflare or another proxy, name it under trusted_proxies in the global options.",
    tried: "Tried with Caddy 2.11.",
    code: target => `handle /stats/* {
    @passed path /stats/f.js /stats/e
    handle @passed {
        uri replace /stats/ /p/${target.split("/p/")[1]}/
        reverse_proxy ${new URL(target).origin} {
            header_up Host ${host(target)}
            header_up X-Frondsight-Address {client_ip}
            header_up -Cookie
            header_up -Authorization
            header_up -Referer
            header_down -Set-Cookie
            transport http {
                dial_timeout 3s
                response_header_timeout 5s
            }
        }
    }
    respond 404
}`,
  },
  {
    key: "pages", label: "Cloudflare Pages", file: "functions/stats/[file].js", language: "js", where: "As a new file, beside the folder of your site and not in it.", ...SRC, metered: true,
    tried: "Tried with Cloudflare's own tool on a computer, and not at Cloudflare itself yet.",
    code: target => `${pass(target, false)}
export const onRequest = ({ request, params }) =>
  pass(request, params.file, request.headers.get("cf-connecting-ip"));`,
  },
  {
    key: "cloudflare", label: "Cloudflare Workers", file: "src/index.js", language: "js", where: "In a Worker of its own, with the route www.example.com/stats/* for your address. It works for every site whose DNS record goes through Cloudflare's proxy.", ...SRC, metered: true,
    tried: "Tried with Cloudflare's own tool on a computer, and not at Cloudflare itself yet.",
    code: target => `${pass(target, false)}
export default {
  fetch: request =>
    pass(request, new URL(request.url).pathname.split("/").pop(), request.headers.get("cf-connecting-ip")),
};`,
  },
  {
    key: "django", label: "Django", file: "frondsight.py", language: "python", where: "As a new file beside urls.py.", ...SRC,
    also: { file: "urls.py", language: "python", where: "Then name it there:", code: `from .frondsight import stats

urlpatterns = [
    path("stats/<str:file>", stats),
    # and what stands there already
]` },
    tried: "Tried with Django 6.1.",
    code: target => `${PYTHON}

from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt

${python(target)}


@csrf_exempt
def stats(request, file):
    if file not in ("f.js", "e"):
        return HttpResponse(status=404)
    body = request.body if request.method == "POST" else None
    address = request.headers.get("X-Forwarded-For", "").split(",")[0].strip() or request.META.get("REMOTE_ADDR", "")
    text, status, headers = pass_on(file, body, request.headers.get("User-Agent", ""), address)
    return HttpResponse(text, status=status, headers=headers)`,
  },
  {
    key: "node", label: "Express", file: "server.js", language: "js", where: "Where your app gets its routes, before a route that answers everything else.", ...SRC,
    tried: "Tried with Express 4 and 5.",
    code: target => `const FRONDSIGHT = "${target}";

/** Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie. */
app.all("/stats/:file", express.text({ type: "*/*", limit: "16kb" }), async (request, response) => {
  const { file } = request.params;
  if (file !== "f.js" && file !== "e") return response.sendStatus(404);
  const visit = request.method === "POST";
  const answer = await fetch(FRONDSIGHT + "/" + file, {
    method: visit ? "POST" : "GET",
    headers: {
      "content-type": "text/plain",
      "user-agent": request.get("user-agent") ?? "",
      "x-frondsight-address": request.get("x-forwarded-for")?.split(",")[0].trim() || request.ip,
    },
    body: visit ? String(request.body) : undefined,
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  const script = !visit && answer?.ok;
  response.status(answer?.status ?? 502).set("cache-control", script ? "public, max-age=3600" : "no-store");
  response.type(script ? "js" : "text").send(script ? await answer.text() : "");
});`,
  },
  {
    key: "fastapi", label: "FastAPI", file: "main.py", language: "python", where: "Where your app gets its routes.", ...SRC,
    tried: "Tried with FastAPI 0.168.",
    code: target => `${PYTHON}

from fastapi import Depends, Request, Response

${python(target)}


async def body_of(request: Request):
    return await request.body() if request.method == "POST" else None


@app.api_route("/stats/{file}", methods=["GET", "POST"], include_in_schema=False)
def frondsight(file: str, request: Request, body=Depends(body_of)):
    if file not in ("f.js", "e"):
        return Response(status_code=404)
    address = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or request.client.host
    return Response(*pass_on(file, body, request.headers.get("user-agent", ""), address))`,
  },
  {
    key: "firebase", label: "Firebase Hosting", file: "functions/index.js", language: "js", where: "Hosting passes nothing on to other servers, so a function does it. Functions need the Blaze plan.", ...SRC, metered: true,
    note: "Take a region near your visitors, and write the same one in both places.",
    also: { file: "firebase.json", language: "json", where: "Then send the two addresses there, before a rule that answers everything else:", code: `{
  "hosting": {
    "rewrites": [
      { "source": "/stats/*", "function": { "functionId": "stats", "region": "us-central1" } }
    ]
  }
}` },
    tried: "Tried with Firebase's own tool on a computer, and not at Firebase itself yet.",
    code: target => `const { onRequest } = require("firebase-functions/v2/https");

const FRONDSIGHT = "${target}";

/** Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie. */
exports.stats = onRequest({ region: "us-central1", maxInstances: 3 }, async (request, response) => {
  const file = request.path.split("/").pop();
  if (file !== "f.js" && file !== "e") return response.sendStatus(404);
  const visit = request.method === "POST";
  const answer = await fetch(FRONDSIGHT + "/" + file, {
    method: visit ? "POST" : "GET",
    headers: {
      "content-type": "text/plain",
      "user-agent": request.get("user-agent") ?? "",
      "x-frondsight-address": request.get("fastly-client-ip") ?? request.ip ?? "",
    },
    body: visit ? request.rawBody : undefined,
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  const script = !visit && answer?.ok;
  response.status(answer?.status ?? 502).set("cache-control", script ? "public, max-age=3600" : "no-store");
  response.type(script ? "js" : "text").send(script ? await answer.text() : "");
});`,
  },
  {
    key: "flask", label: "Flask", file: "app.py", language: "python", where: "Where your app gets its routes.", ...SRC,
    refused: "If your app uses CSRFProtect of Flask-WTF, write @csrf.exempt above def frondsight.",
    tried: "Tried with Flask 3.1.",
    code: target => `${PYTHON}

from flask import request

${python(target)}


@app.route("/stats/<file>", methods=["GET", "POST"])
def frondsight(file):
    if file not in ("f.js", "e"):
        return "", 404
    body = request.get_data() if request.method == "POST" else None
    address = request.access_route[0] if request.access_route else ""
    return pass_on(file, body, request.headers.get("User-Agent", ""), address)`,
  },
  {
    key: "laravel", label: "Laravel", file: "routes/frondsight.php", language: "php", where: "As a new file. Outside of routes/web.php nobody asks visits for a token, and no session begins.", ...SRC,
    note: "Laravel 10 and older have no withRouting(). There, write require base_path('routes/frondsight.php'); inside $this->routes() in app/Providers/RouteServiceProvider.php.",
    also: { file: "bootstrap/app.php", language: "php", where: "Then load it there, inside withRouting():", code: `then: fn () => require __DIR__.'/../routes/frondsight.php',` },
    tried: "Tried with Laravel 10 and 13.",
    code: target => `<?php

use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Http;
use Illuminate\\Support\\Facades\\Route;

// Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie.
Route::match(['get', 'post'], '/stats/{file}', function (Request $request, string $file) {
    $target = '${target}';
    $visit = $request->isMethod('post');
    $address = trim(explode(',', $request->header('X-Forwarded-For') ?: $request->ip())[0]);
    $call = Http::connectTimeout(3)->timeout(5)
        ->withUserAgent($request->userAgent() ?? '')
        ->withHeaders(['X-Frondsight-Address' => $address]);
    $answer = rescue(fn () => $visit
        ? $call->withBody($request->getContent(), 'text/plain')->post("$target/$file")
        : $call->get("$target/$file"), null, false);
    $script = ! $visit && $answer?->status() === 200;

    return response($script ? $answer->body() : '', $answer?->status() ?? 502, [
        'Content-Type' => $script ? 'text/javascript; charset=utf-8' : 'text/plain',
        'Cache-Control' => $script ? 'public, max-age=3600' : 'no-store',
    ]);
})->whereIn('file', ['f.js', 'e']);`,
  },
  {
    key: "netlify", label: "Netlify", file: "netlify/functions/stats.mjs", language: "js", where: "As a new file.", ...SRC, metered: true,
    tried: "Tried with Netlify's own tool on a computer, and not at Netlify itself yet.",
    code: target => `${pass(target, false)}
export default (request, context) => pass(request, context.params.file, context.ip);
export const config = { path: "/stats/:file" };`,
  },
  {
    key: "next", label: "Next.js", file: "app/stats/[file]/route.ts", language: "ts", where: "As a new file. In a project with a src folder it belongs into src/app.", ...SRC,
    note: "If proxy.ts or middleware.ts asks people to sign in, leave /stats out of it.",
    tried: "Tried with Next.js 16.",
    code: target => `${pass(target, true)}
const handle = async (request: Request, { params }: { params: Promise<{ file: string }> }) =>
  pass(request, (await params).file, ${FIRST});
export { handle as GET, handle as POST };`,
  },
  {
    key: "nginx", label: "Nginx", file: "In the server block of your site", language: "nginx", where: "Then run nginx -t and reload Nginx.", ...SRC,
    blind: "Behind Cloudflare or another proxy, tell Nginx how to find the address of the visitor, with set_real_ip_from and real_ip_header.",
    note: "On Red Hat, Fedora and Amazon Linux the list of certificates is /etc/pki/tls/certs/ca-bundle.crt.",
    tried: "Tried with Nginx 1.24.",
    code: target => `location ~ ^/stats/(f\\.js|e)$ {
    rewrite ^/stats/(.+)$ /p/${target.split("/p/")[1]}/$1 break;
    proxy_pass ${new URL(target).origin};
    proxy_pass_request_headers off;
    proxy_set_header Host ${host(target)};
    proxy_set_header User-Agent $http_user_agent;
    proxy_set_header Accept-Encoding $http_accept_encoding;
    proxy_set_header X-Frondsight-Address $remote_addr;
    proxy_hide_header Set-Cookie;
    proxy_connect_timeout 3s;
    proxy_read_timeout 5s;
    proxy_ssl_server_name on;
    proxy_ssl_verify on;
    proxy_ssl_verify_depth 4;
    proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
}`,
  },
  {
    key: "nuxt", label: "Nuxt", file: "server/routes/stats/[file].ts", language: "ts", where: "As a new file.", ...SRC, note: "It needs a server, so it does not work after nuxt generate.",
    tried: "Tried with Nuxt 4.",
    code: target => `${pass(target, true)}
export default defineEventHandler(event =>
  pass(toWebRequest(event), getRouterParam(event, "file"), getRequestIP(event, { xForwardedFor: true })));`,
  },
  {
    key: "php", label: "PHP or WordPress", file: "stats.php", language: "php", where: "As a new file in the folder of your website, beside index.php.", src: "/stats.php", api: "/stats.php",
    note: "It needs the extension curl, which nearly every host has.",
    tried: "Tried with PHP 8.3.",
    code: target => `<?php
// Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie.
const FRONDSIGHT = '${target}';

$visit = $_SERVER['REQUEST_METHOD'] === 'POST';
$address = trim(explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'])[0]);
$call = curl_init(FRONDSIGHT . ($visit ? '/e' : '/f.js'));
curl_setopt_array($call, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_CONNECTTIMEOUT => 3,
    CURLOPT_TIMEOUT => 5,
    CURLOPT_USERAGENT => $_SERVER['HTTP_USER_AGENT'] ?? '',
    CURLOPT_HTTPHEADER => ['Content-Type: text/plain', 'X-Frondsight-Address: ' . $address],
]);
if ($visit) curl_setopt($call, CURLOPT_POSTFIELDS, file_get_contents('php://input'));
$answer = curl_exec($call);
$status = curl_getinfo($call, CURLINFO_HTTP_CODE) ?: 502;
$script = !$visit && $status === 200;

http_response_code($status);
header('Content-Type: ' . ($script ? 'text/javascript; charset=utf-8' : 'text/plain'));
header('Cache-Control: ' . ($script ? 'public, max-age=3600' : 'no-store'));
if ($script) echo $answer;`,
  },
  {
    key: "router", label: "React Router or Remix", file: "app/routes/stats.$file.ts", language: "ts", where: 'As a new file. When your routes stand in app/routes.ts, add route("stats/:file", "routes/stats.$file.ts") there.', ...SRC,
    blind: "It learns the address of a visitor from the proxy or the host in front of it. When there is none, take the way with the DNS record.",
    tried: "Tried with React Router 8.",
    code: target => `${pass(target, true)}
const handle = ({ request, params }: { request: Request; params: { file?: string } }) =>
  pass(request, params.file, ${FIRST});
export { handle as loader, handle as action };`,
  },
  {
    key: "rails", label: "Ruby on Rails", file: "app/controllers/frondsight_controller.rb", language: "ruby", where: "As a new file.", ...SRC,
    also: { file: "config/routes.rb", language: "ruby", where: "Then name it there:", code: 'match "stats/:file", to: "frondsight#stats", via: [:get, :post], file: /f\\.js|e/, format: false' },
    tried: "Tried with Rails 8.1.",
    code: target => `require "net/http"

# Passes the script and the visits on. Of a visitor only the address and the name of the browser go along, never a cookie.
# It is an ActionController::API, because the other kind asks visits for a token.
class FrondsightController < ActionController::API
  ADDRESS = "${target}"

  def stats
    uri = URI("#{ADDRESS}/#{params[:file]}")
    call = request.post? ? Net::HTTP::Post.new(uri) : Net::HTTP::Get.new(uri)
    call.body = request.raw_post if request.post?
    call["Content-Type"] = "text/plain"
    call["User-Agent"] = request.user_agent.to_s
    call["X-Frondsight-Address"] = request.remote_ip.to_s
    answer = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https", open_timeout: 3, read_timeout: 5, max_retries: 0) { |http| http.request(call) }
    script = request.get? && answer.code == "200"
    response.set_header("Cache-Control", script ? "public, max-age=3600" : "no-store")
    render body: script ? answer.body : "", status: answer.code.to_i, content_type: script ? "text/javascript; charset=utf-8" : "text/plain"
  rescue StandardError
    head :bad_gateway
  end
end`,
  },
  {
    key: "svelte", label: "SvelteKit", file: "src/routes/stats/[file]/+server.ts", language: "ts", where: "As a new file.", ...SRC,
    note: "It needs a server, so it does not work with adapter-static.",
    refused: "When visits are answered with 403, set ORIGIN to the address of your site.",
    tried: "Tried with SvelteKit 3.",
    code: target => `import type { RequestHandler } from "./$types";

${pass(target, true)}
const handle: RequestHandler = ({ request, params, getClientAddress }) =>
  pass(request, params.file, ${FIRST} || getClientAddress());
export { handle as GET, handle as POST };`,
  },
  {
    key: "vercel", label: "Vercel, without Next.js", file: "api/stats.js", language: "js", where: "As a new file.", src: "/api/stats", api: "/api/stats", metered: true,
    tried: "Tried with what Vercel's own builder makes of it, and not at Vercel itself yet.",
    code: target => `${pass(target, false)}
const handle = request =>
  pass(request, request.method === "POST" ? "e" : "f.js", ${FIRST});
export { handle as GET, handle as POST };`,
  },
  {
    key: "other", label: "Something else", file: "What your server has to do", language: "text", where: "Any server that can ask another one can do this. A coding assistant can write it from this text.", ...SRC,
    code: target => `Everything goes to this address, which holds a key:
  ${target}

Pass these two on, and answer 404 to everything else below /stats/:
  GET  /stats/f.js  ->  GET  that address + /f.js
  POST /stats/e     ->  POST that address + /e, with the same body

Send these headers along, and no others:
  User-Agent: as the browser sent it
  X-Frondsight-Address: the IP address of the visitor
  Content-Type: text/plain
Never send Cookie or Authorization.

Give back the status. For /stats/f.js also the body, with:
  Content-Type: text/javascript; charset=utf-8
  Cache-Control: public, max-age=3600 when the status is 200, or else no-store
For /stats/e give back no body, with:
  Cache-Control: no-store

Wait five seconds at most, and answer 502 after that.`,
  },
];

/** Where there is nothing to copy, and which way to take. */
export const PATH_ADVICE: { key: string; label: string; says: string }[] = [
  { key: "digitalocean", label: "DigitalOcean", says: "On the App Platform, take the text for what your app is written in. On a Droplet, take the one for Nginx, Apache or Caddy. A static site there has no server of its own, so take the way with the DNS record." },
  { key: "files", label: "Vue.js, GitHub Pages, or a site of files only", says: "Files cannot pass anything on. Take the way with the DNS record. If Nginx, Apache or Caddy hands your files out, its text works as well, and so do those for Netlify, Cloudflare Pages, Firebase Hosting and Vercel." },
  { key: "builder", label: "Webflow, Framer, Wix, Squarespace or Shopify", says: "A site builder passes nothing on. Take the way with the DNS record: you make it where your domain is managed, and the builder never notices." },
];
/** Everything there is to choose from, by name, and what fits nowhere at the end. */
export const PATH_CHOICES = [...PATH_GUIDES, ...PATH_ADVICE].map(({ key, label }) => ({ value: key, label })).sort((a, b) => Number(a.value === "other") - Number(b.value === "other") || a.label.localeCompare(b.label, "en"));
