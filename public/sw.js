/**
 * FrondSight's service worker. It shows messages, opens the page behind them, and has one page for when there is no network:
 * the sums of the last overview, with their time. It keeps nothing else, and no page of the app ever comes out of a store.
 * A new version takes over at the next start. Never delete this file: browsers that have it would go on using what they have.
 */
const STORE = "frondsight-overview", OVERVIEW = "/kept-overview", LOGIN = "/login";
// Doors for programs, what is shown to strangers, and every page where somebody proves who they are. The worker stays out of these.
const NOT_OURS = /^\/(api|f\.js|sdk|send|scripts|packages|p|_next|\.well-known|share|widget|pricing|terms|privacy|dpa|login|signup|welcome|confirm|forgot|reset|verify|setup|join|oauth|connect)(\/|$)/;

self.addEventListener("activate", event => event.waitUntil(caches.keys().then(names => Promise.all(names.filter(name => name.startsWith("frondsight-") && name !== STORE).map(name => caches.delete(name))))));

/** Only pages of this install. An address of somebody else would open under our name. */
const ours = address => { try { const url = new URL(address || "/", self.location.origin); if (url.origin === self.location.origin) return url.href; } catch { /* Then the first page. */ } return `${self.location.origin}/`; };
self.addEventListener("push", event => {
  let said = {};
  try { said = event.data.json().notification ?? {}; } catch { /* Not ours, or no text. Something has to be shown all the same, or the browser says it for us. */ }
  const tag = said.tag || undefined;
  event.waitUntil(self.registration.showNotification(said.title || "FrondSight", { body: said.body || "", tag, renotify: Boolean(tag && said.renotify), icon: "/icon-192.png", badge: "/badge-96.png", data: { url: ours(said.navigate) } }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = ours(event.notification.data?.url);
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    return open.find(client => client.url === url)?.focus() ?? self.clients.openWindow(url);
  })());
});

const forget = () => caches.delete(STORE);
const kept = async () => { try { return await (await (await caches.open(STORE)).match(OVERVIEW))?.json(); } catch { return undefined; } };
/** Short texts and nothing else, whatever the page sent. */
const text = (value, most = 80) => (typeof value === "string" ? value.slice(0, most) : "");
async function keep({ person, site, period, at, figures } = {}) {
  const copy = { person: text(person), site: { id: text(site?.id), name: text(site?.name) }, period: text(period), at: Number(at), figures: (Array.isArray(figures) ? figures : []).slice(0, 12).map(figure => ({ label: text(figure?.label), value: text(figure?.value), change: text(figure?.change) })) };
  if (copy.person && copy.site.id && Number.isFinite(copy.at)) await (await caches.open(STORE)).put(OVERVIEW, new Response(JSON.stringify(copy)));
}
self.addEventListener("message", event => {
  const { type, overview, person, sites } = event.data ?? {};
  if (type === "keep") event.waitUntil(keep(overview));
  if (type === "forget") event.waitUntil(forget());
  // Somebody else is signed in, or the site is no longer theirs.
  if (type === "check") event.waitUntil(kept().then(copy => (copy && (copy.person !== person || !sites?.includes(copy.site.id)) ? forget() : undefined)));
});

const SIGNS = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = value => String(value).replace(/[&<>"']/g, sign => SIGNS[sign]);
async function withoutNetwork() {
  const copy = await kept(), when = copy && new Date(copy.at).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>No connection · FrondSight</title><style>
:root{color-scheme:light dark;--back:#fafbfa;--card:#fff;--line:#e3e6e3;--text:#151a16;--soft:#5c665e}@media (prefers-color-scheme:dark){:root{--back:#090c0a;--card:#121613;--line:#262c27;--text:#f1f4f1;--soft:#9aa59c}}
body{margin:0;background:var(--back);color:var(--text);font:16px/1.5 Inter,system-ui,sans-serif}main{max-width:560px;margin:0 auto;padding:max(32px,env(safe-area-inset-top)) 20px 32px}h1{font-size:22px;font-weight:500;margin:0 0 4px}h2{font-size:16px;font-weight:500;margin:0 0 12px}p{margin:0 0 20px;color:var(--soft)}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:0 0 24px}dl div{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}dt{font-size:14px;color:var(--soft)}dd{margin:0;font-size:22px;overflow-wrap:anywhere}dd small{font-size:14px;color:var(--soft)}
a{display:inline-block;color:inherit;border:1px solid var(--line);border-radius:10px;padding:10px 16px;text-decoration:none;background:var(--card)}</style><main>${copy
    ? `<h1>${html(copy.site.name)}</h1><p>There is no connection. These numbers are from ${html(when)}, and not up to date.</p>${copy.period ? `<h2>${html(copy.period)}</h2>` : ""}<dl>${copy.figures.map(({ label, value, change }) => `<div><dt>${html(label)}</dt><dd>${html(value)}${change ? ` <small>${html(change)}</small>` : ""}</dd></div>`).join("")}</dl>`
    : "<h1>There is no connection</h1><p>FrondSight cannot be reached right now. Check the network of this device.</p>"}<a href="">Try again</a></main></html>`;
  return new Response(page, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
}
self.addEventListener("fetch", event => {
  const { request } = event, { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin) return;
  // Whoever is sent there has no valid session any more.
  if (pathname === LOGIN) event.waitUntil(forget());
  if (request.mode !== "navigate" || request.method !== "GET" || NOT_OURS.test(pathname)) return;
  event.respondWith((async () => {
    try {
      const answer = await fetch(request);
      if (answer.status === 404) { const copy = await kept(); if (copy && pathname.split("/")[1] === copy.site.id) await forget(); }
      return answer;
    } catch { return withoutNetwork(); }
  })());
});
