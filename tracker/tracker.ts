/**
 * The tracking script. No cookies and nothing stored on the device, unless the page calls frondsight("consent", true).
 * URLs are scrubbed here before they are sent, and once more on the server.
 *
 * On the script tag: data-site is required. data-track="outbound downloads forms" counts those by themselves, data-payments
 * marks Stripe payment links, data-hash reads routes such as #/orders, data-auto="false" leaves page views to you, and
 * data-local counts visits on localhost. Opening a page with ?frondsight=ignore leaves this browser out, ?frondsight=count
 * brings it back.
 */
type Api = ((command: string, ...args: any[]) => void) & { q?: IArguments[]; loaded?: boolean; visit?: string };

(() => {
  const w = window as Window & { frondsight?: Api };
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script || w.frondsight?.loaded) return;
  const data = script.dataset, site = data.site;
  if (!site) { console.warn("[frondsight] data-site is missing on the script tag."); return; }
  const endpoint = data.api || new URL("/api/e", script.src).href;
  const nav = navigator as Navigator & { webdriver?: boolean; globalPrivacyControl?: boolean };
  const store = (fn: (s: Storage) => string | null | void) => { try { return fn(localStorage) || undefined; } catch { return undefined; } };
  const on = (key: string) => key in data && data[key] !== "false";
  const wants = (what: string) => (data.track || "").split(/[\s,]+/).includes(what);
  const KEY = "frondsight_id";

  let uid: string | undefined, aid: string | undefined, vid = store(s => s.getItem(KEY)), justAgreed: 1 | undefined, last = "", visit = "";

  const local = !on("local") && /^(localhost$|127\.|\[::1\]|.*\.(local|localhost|test)$)/.test(location.hostname);
  const muted = () => nav.webdriver || !!store(s => s.getItem("frondsight_ignore")) || local || location.protocol === "file:";
  const id = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""));

  // How this page was reached: the host that linked here, and the campaign in the address. It counts until the visitor moves on.
  const query = new URLSearchParams(location.search), own = query.get("frondsight");
  if (own === "ignore") store(s => s.setItem("frondsight_ignore", "1")); else if (own === "count") store(s => s.removeItem("frondsight_ignore"));
  if (local) console.info('[frondsight] Visits on this address are not counted. Add data-local="true" to the script tag to try it here.');
  else if (own) console.info(`[frondsight] Visits from this browser are ${muted() ? "left out" : "counted"}.`);
  const tag = (...keys: string[]) => { for (const key of keys) { const value = query.get(key); if (value) return value.slice(0, 120); } return undefined; };
  let from: string | undefined;
  try { from = document.referrer ? new URL(document.referrer).origin : undefined; } catch { /* not a URL */ }
  // The mark of an ad platform. Only its name is sent. The last one in the address was added by the place the visitor came from.
  const mark = [...query.keys()].filter(key => /^(gclid|[gw]braid|gad_source|msclkid|yclid|ttclid|twclid|li_fat_id|rdt_cid|sccid|fbclid|epik)$/i.test(key)).pop();
  let entry: Record<string, string | undefined> = {
    r: from, us: tag("utm_source", "ref", "via"), um: tag("utm_medium"), uc: tag("utm_campaign"), ut: tag("utm_content"), ux: tag("utm_term"), ci: mark,
    // The campaign's number. Google puts it on every ad, and a link that somebody copied from an ad and posted elsewhere still has it.
    ui: tag("utm_id") || (/^[gw]/.test(mark || "") ? tag("gad_campaignid") : undefined),
  };

  const here = () => { const route = on("hash") && /^#!?\/([^?]*)/.exec(location.hash); return route ? `${location.pathname.replace(/\/$/, "")}/${route[1]}` : location.pathname; };
  /** Ids, tokens and addresses never leave the page, and neither does the query string. */
  const scrub = (path: string) => path.split("/").map(part => {
    let text = part;
    try { text = decodeURIComponent(part); } catch { /* keep as is */ }
    return /@/.test(text) ? ":redacted" : /^[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}$/i.test(text) || /^\d{4,}$/.test(text) || /^[0-9a-f]{16,}$/i.test(text) || (text.length >= 20 && !/[-_.]/.test(text)) || (text.length >= 16 && /\d/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text)) ? ":id" : part;
  }).join("/");

  const send = (name: string, props?: object, key = id()) => {
    if (muted()) return;
    let zone: string | undefined;
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* old browser */ }
    const body = JSON.stringify({ s: site, n: name, u: location.origin + scrub(here()), p: props, uid, aid, vid, vn: justAgreed, tz: zone, w: innerWidth, k: key, ...entry });
    // A plain text request that outlives the page and brings no cookies. A beacon always brings them, and the usual block lists
    // stop every beacon to another domain while the browser says it was sent. Only browsers that lack keepalive still use one.
    if ("keepalive" in Request.prototype) fetch(endpoint, { method: "POST", body, keepalive: true, mode: "no-cors", credentials: "omit" }).catch(() => {});
    else nav.sendBeacon?.(endpoint, new Blob([body], { type: "text/plain" }));
  };

  const page = (again = false) => {
    const now = here();
    if (now === last && !again) return;
    if (last) entry = {};
    last = now;
    const key = id();
    // Names this page view. Send it along with a signup or a payment, and the visit behind it is credited.
    api.visit = visit = `fs_visit_${key}`;
    send("$pageview", undefined, key);
  };

  const run = (command: string, ...args: any[]) => {
    if (command === "track" && typeof args[0] === "string") send(args[0], args[1]);
    else if (command === "identify") {
      const next = args[0] || {}, text = (value: unknown) => (value === undefined || value === null ? undefined : String(value)), u = text(next.userId), a = text(next.accountId);
      const changed = u !== uid || a !== aid || next.accountProps;
      uid = u; aid = a;
      if (changed && (uid || aid)) send("$identify", next.accountProps);
    } else if (command === "reset") { uid = aid = undefined; if (vid) { vid = undefined; store(s => s.removeItem(KEY)); } }
    else if (command === "page") page(true);
    else if (command === "consent") {
      if (args[0] && !nav.globalPrivacyControl) {
        if (vid) return;
        vid = id(); justAgreed = 1; store(s => s.setItem(KEY, vid!));
        // Moves the visit that is already going on to the new id.
        if (last) send("$ping");
      } else { vid = justAgreed = undefined; store(s => s.removeItem(KEY)); }
    }
  };

  const queued = w.frondsight?.q || [];
  const api: Api = Object.assign((command: string, ...args: any[]) => run(command, ...args), { loaded: true });
  w.frondsight = api;
  for (const args of queued) run(...(Array.from(args) as [string]));

  if (data.auto !== "false") {
    const later = () => setTimeout(() => page(), 0);
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method];
      history[method] = function (...args: any) { const result = original.apply(this, args); later(); return result; };
    }
    addEventListener("popstate", later);
    // Back to a page that the browser kept as it was: no script runs again, but it is a new view.
    addEventListener("pageshow", event => { if (event.persisted) page(true); });
    if ((document as any).prerendering) document.addEventListener("prerenderingchange", () => page(), { once: true }); else page();
  }

  const clicked = (event: MouseEvent) => {
    if (event.button > 1) return;
    const target = event.target as Element | null, marked = target?.closest?.("[data-frondsight-event]") as HTMLElement | null, link = target?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (marked && event.type === "click") {
      const props: Record<string, string> = {};
      for (const [key, value] of Object.entries(marked.dataset)) if (key.startsWith("frondsightProp") && value) { const name = key.slice(14); props[name.charAt(0).toLowerCase() + name.slice(1)] = value; }
      send(marked.dataset.frondsightEvent!, props);
    }
    if (!link || !/^https?:$/.test(link.protocol)) return;
    if (on("payments") && (link.hostname === "buy.stripe.com" || "frondsightPay" in link.dataset) && (aid || visit)) {
      const url = new URL(link.href);
      if (!url.searchParams.has("client_reference_id") || url.searchParams.get("client_reference_id")!.startsWith("fs_visit_")) { url.searchParams.set("client_reference_id", aid || visit); link.href = url.href; }
    }
    const file = /[^/]*\.(pdf|zip|docx?|xlsx?|pptx?|csv|dmg|exe|msi|pkg|apk|mp3|mp4|mov|txt|rar|7z|gz|epub|ics)$/i.exec(link.pathname);
    if (file && wants("downloads")) send("file_downloaded", { file: scrub(file[0]), type: file[1].toLowerCase() });
    else if (link.hostname !== location.hostname && wants("outbound")) send("outbound_link_clicked", { to: link.hostname });
  };
  document.addEventListener("click", clicked, true);
  document.addEventListener("auxclick", clicked, true);
  if (wants("forms")) document.addEventListener("submit", event => { const form = event.target as HTMLFormElement; send("form_submitted", { form: form.getAttribute("id") || form.getAttribute("name") || undefined }); }, true);

  // One small message when the page is hidden, so the time on the last page is known.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && last) send("$ping"); });
})();
