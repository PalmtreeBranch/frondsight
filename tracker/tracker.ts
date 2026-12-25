// SPDX-License-Identifier: MIT
/**
 * The tracking script. No cookies and nothing stored on the device, unless the page calls frondsight("consent", true).
 * URLs are scrubbed here before they are sent, and once more on the server.
 *
 * On the script tag: data-site is required. data-track="leads outbound downloads forms" counts those by themselves,
 * data-payments marks payment links of Stripe and Polar, data-hash reads routes such as #/orders, data-auto="false" leaves page views to
 * you, and data-local counts visits on localhost. Opening a page with ?frondsight=ignore leaves this browser out,
 * ?frondsight=count brings it back.
 *
 * For split Marketing + Product Portal setups: data-product-site sets the Portal site id, data-product-paths (e.g. "/portal,/app")
 * or data-product-hosts (e.g. "app.example.com") routes hits dynamically to the Portal site, and data-bridge-hosts hands off
 * cookie-free first-touch attribution across subdomains.
 *
 * Where an address can hold a secret, frondsight("page", "/booking?utm_source=news") says what to count in its place, and
 * frondsight("page", null) that nothing may be sent from this page. Both hold until the next page view.
 *
 * On anything else: data-frondsight-event="name" counts a click, and data-frondsight-lead="Demo request" counts a lead, when
 * the form is sent, the calendar inside is booked, or the link or button is clicked. data-frondsight-seen="name" counts once
 * in each page view, when somebody has had that part of the page in sight for a second.
 */
type Api = ((command: string, ...args: any[]) => void) & {
  q?: IArguments[];
  loaded?: boolean;
  visit?: string;
  marketingVisit?: string;
  attribution?: Record<string, string>;
};

(() => {
  const w = window as Window & { frondsight?: Api };
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script || w.frondsight?.loaded) return;
  const data = script.dataset, site = data.site;
  if (!site) { console.warn("[frondsight] data-site is missing on the script tag."); return; }
  const endpoint = data.api || new URL("/api/e", script.src).href;
  const nav = navigator as Navigator & { webdriver?: boolean; globalPrivacyControl?: boolean };
  const store = (fn: (s: Storage) => string | null | void) => { try { return fn(localStorage) || undefined; } catch { return undefined; } };
  const sStore = (fn: (s: Storage) => string | null | void) => { try { return fn(sessionStorage) || undefined; } catch { return undefined; } };
  const on = (key: string) => key in data && data[key] !== "false";
  const wants = (what: string) => (data.track || "").split(/[\s,]+/).includes(what);
  const splitList = (value?: string) => (value || "").split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
  const KEY = "frondsight_id", ORIGIN_KEY = "frondsight_origin";

  const productSite = data.productSite || undefined;
  const productPaths = splitList(data.productPaths).map(p => p.replace(/\/\*$/, "").replace(/\/+$/, "") || "/");
  const productHosts = splitList(data.productHosts).map(h => h.toLowerCase().replace(/^www\./, ""));
  const bridgeHosts = splitList(data.bridgeHosts).map(h => h.toLowerCase().replace(/^www\./, ""));
  const splitMode = !!(productSite || bridgeHosts.length);
  const hostIn = (list: string[], host: string) => {
    const clean = host.toLowerCase().replace(/^www\./, "");
    return list.some(entry => (entry.startsWith("*.") ? clean.endsWith(entry.slice(1)) : clean === entry));
  };

  let uid: string | undefined, aid: string | undefined, vid = store(s => s.getItem(KEY)), justAgreed: 1 | undefined, last = "", lastSite = "", visit = "";
  let marketingVisit: string | undefined, attribution: Record<string, string> | undefined, handoffUsed = false;
  /** The page that everything is counted on: what the address bar says, unless the site gave another address. */
  let at: URL | Location | undefined = location;

  const local = !on("local") && /^(localhost$|127\.|\[::1\]|.*\.(local|localhost|test)$)/.test(location.hostname);
  const muted = () => !at || nav.webdriver || !!store(s => s.getItem("frondsight_ignore")) || local || location.protocol === "file:";
  const id = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""));

  const own = new URLSearchParams(location.search).get("frondsight");
  if (own === "ignore") store(s => s.setItem("frondsight_ignore", "1")); else if (own === "count") store(s => s.removeItem("frondsight_ignore"));
  if (local) console.info('[frondsight] Visits here are not counted. Add data-local="true" to the script tag to try it out.');
  else if (own) console.info(`[frondsight] Visits from this browser are ${muted() ? "left out" : "counted"}.`);
  let from: string | undefined;
  try { from = new URL(document.referrer).origin; } catch { /* nobody did, or the browser keeps it to itself */ }
  /** Click ids kept in memory on the landing page and sent only when the visitor has agreed to a lasting id. */
  const readClicks = (search: string): Record<string, string> | undefined => {
    const query = new URLSearchParams(search), found: Record<string, string> = {};
    for (const key of ["gclid", "gbraid", "wbraid", "msclkid"]) {
      const val = query.get(key);
      if (val && /^[A-Za-z0-9][A-Za-z0-9_-]{9,499}$/.test(val)) found[key] = val;
    }
    return Object.keys(found).length ? found : undefined;
  };
  let pendingClicks = readClicks(location.search);
  /** How a page was reached: the site that linked here, and the campaign in the address. */
  const arrival = (): Record<string, string | undefined> => {
    const query = new URLSearchParams(at!.search);
    const tag = (key: string) => (query.get(key) || "").slice(0, 120) || undefined;
    // The mark of an ad platform. Only its name is sent. The last one in the address was added by the place the visitor came from.
    const mark = [...query.keys()].filter(key => /^(gclid|[gw]braid|gad_source|msclkid|yclid|ttclid|twclid|li_fat_id|rdt_cid|sccid|fbclid|epik)$/i.test(key)).pop();
    return {
      r: from, us: tag("utm_source") || tag("ref") || tag("via"), um: tag("utm_medium"), uc: tag("utm_campaign"), ut: tag("utm_content"), ux: tag("utm_term"), ci: mark,
      // The campaign's number. Google puts it on every ad, and a link that somebody copied from an ad and posted elsewhere still has it.
      ui: tag("utm_id") || (/^[gw]/.test(mark || "") ? tag("gad_campaignid") : undefined),
    };
  };
  const ATTR_KEYS = ["r", "us", "um", "uc", "ut", "ux", "ci", "ui"] as const;
  const pickAttr = (src: Record<string, string | undefined>): Record<string, string> | undefined => {
    const out: Record<string, string> = {};
    for (const k of ATTR_KEYS) if (src[k]) out[k] = src[k]!;
    return Object.keys(out).length ? out : undefined;
  };
  const saveOrigin = () => {
    if (!splitMode && !marketingVisit) return;
    const payload: Record<string, string> = { ...(attribution || {}) };
    if (marketingVisit) payload.v = marketingVisit;
    if (Object.keys(payload).length) sStore(s => s.setItem(ORIGIN_KEY, JSON.stringify(payload)));
  };

  // Capture cross-subdomain marketing bridge param once and strip it cleanly before patching history.replaceState.
  const bridgeParams = new URLSearchParams(location.search);
  const fsv = bridgeParams.get("_fsv");
  if (fsv && /^fs_visit_[A-Za-z0-9-]{8,64}$/.test(fsv)) {
    marketingVisit = fsv;
    attribution = pickAttr(arrival());
    saveOrigin();
    bridgeParams.delete("_fsv");
    const nextSearch = bridgeParams.toString();
    try { history.replaceState(history.state, "", location.pathname + (nextSearch ? `?${nextSearch}` : "") + location.hash); } catch { /* ignore */ }
  } else if (splitMode) {
    const raw = sStore(s => s.getItem(ORIGIN_KEY));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Record<string, string>;
        if (parsed.v) marketingVisit = parsed.v;
        attribution = pickAttr(parsed);
      } catch { /* ignore */ }
    }
  }

  // It counts until the visitor moves on.
  let entry = arrival();

  const here = () => { const { pathname, hash } = at!, route = on("hash") && /^#!?\/([^?]*)/.exec(hash); return route ? `${pathname.replace(/\/$/, "")}/${route[1]}` : pathname; };
  const isProduct = () => {
    if (!productSite || !at) return false;
    if (productHosts.length && hostIn(productHosts, at.hostname)) return true;
    const path = here();
    return productPaths.some(prefix => prefix === "/" || path === prefix || path.startsWith(`${prefix}/`));
  };
  const activeSite = () => (isProduct() ? productSite! : site);

  /** Ids, tokens and addresses never leave the page, and neither does the query string. */
  const scrub = (path: string) => path.split("/").map(part => {
    let text = part;
    try { text = decodeURIComponent(part); } catch { /* keep as is */ }
    return /@/.test(text) ? ":redacted" : /^[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}$/i.test(text) || /^\d{4,}$/.test(text) || /^[0-9a-f]{16,}$/i.test(text) || (text.length >= 20 && !/[-_.]/.test(text)) || (text.length >= 16 && /\d/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text)) ? ":id" : part;
  }).join("/");

  const syncApi = () => {
    if (marketingVisit) api.marketingVisit = marketingVisit;
    if (attribution) api.attribution = { ...attribution };
  };

  const withHandoff = (currentSite: string, base: Record<string, string | undefined>) => {
    if (currentSite !== productSite || handoffUsed || !attribution) return base;
    handoffUsed = true;
    const merged = { ...base };
    for (const k of ATTR_KEYS) if (!merged[k] && attribution[k]) merged[k] = attribution[k];
    return merged;
  };

  const send = (name: string, props?: object, key = id()) => {
    if (muted()) return;
    let zone: string | undefined;
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* old browser */ }
    const cid = vid ? pendingClicks : undefined;
    if (cid) pendingClicks = undefined;
    const targetSite = activeSite();
    const carried = name === "$identify" || name === "$pageview" ? withHandoff(targetSite, entry) : entry;
    const body = JSON.stringify({ s: targetSite, n: name, u: location.origin + scrub(here()), p: props, uid, aid, vid, vn: justAgreed, cid, tz: zone, w: innerWidth, k: key, ...carried });
    // A plain text request that outlives the page and brings no cookies. A beacon always brings them, and the usual block lists
    // stop every beacon to another domain while the browser says it was sent. Only browsers that lack keepalive still use one.
    if ("keepalive" in Request.prototype) fetch(endpoint, { method: "POST", body, keepalive: true, mode: "no-cors", credentials: "omit" }).catch(() => {});
    else nav.sendBeacon?.(endpoint, new Blob([body], { type: "text/plain" }));
  };

  const page = (again?: boolean) => {
    // Loaded ahead of time, and maybe never looked at.
    if ((document as any).prerendering) { document.addEventListener("prerenderingchange", () => page(again)); return; }
    if (!at) return;
    const now = here(), currentSite = activeSite();
    if (now === last && currentSite === lastSite && !again) return;
    entry = last ? {} : arrival();
    last = now;
    lastSite = currentSite;
    const key = id();
    // Names this page view. Send it along with a signup or a payment, and the visit behind it is credited.
    api.visit = visit = `fs_visit_${key}`;
    if (splitMode && currentSite === site) {
      const freshAttr = pickAttr(entry);
      if (!marketingVisit || freshAttr) marketingVisit = visit;
      if (freshAttr) attribution = { ...(attribution || {}), ...freshAttr };
      saveOrigin();
    }
    syncApi();
    send("$pageview", undefined, key);
    fresh();
  };

  const lead = (kind?: unknown, props?: object) => send("lead", { ...props, kind });
  /** What an element says next to its name: data-frondsight-prop-plan="pro" becomes plan: "pro". */
  const details = (element: HTMLElement) => {
    const props: Record<string, string> = {}, all = element.dataset;
    for (const key in all) if (/^frondsightProp./.test(key) && all[key]) props[key[14].toLowerCase() + key.slice(15)] = all[key]!;
    return props;
  };
  // Parts of a page that count when they were in sight: half of one, or of a tall one enough to fill much of the window.
  const waits = new Map<Element, ReturnType<typeof setTimeout>>(); let counted = new Set<Element>(), planned = 0;
  const sight: IntersectionObserver | undefined = !("IntersectionObserver" in w) ? undefined : new IntersectionObserver(list => {
    for (const { target, intersectionRatio, intersectionRect } of list) {
      const inside = intersectionRatio >= 0.5 || intersectionRect.height > innerHeight * 0.4, wait = waits.get(target);
      if (inside && !wait) waits.set(target, setTimeout(() => { counted.add(target); sight!.unobserve(target); send((target as HTMLElement).dataset.frondsightSeen!, details(target as HTMLElement)); }, 1_000));
      else if (!inside && wait) { clearTimeout(wait); waits.delete(target); }
    }
  }, { threshold: [0, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5] });
  const seek = () => { planned = 0; for (const part of document.querySelectorAll("[data-frondsight-seen]")) if (!counted.has(part)) sight!.observe(part); };
  /** A new page view, so each part can count again. */
  const fresh = () => { if (!sight) return; sight.disconnect(); waits.forEach(clearTimeout); waits.clear(); counted = new Set(); seek(); };
  if (sight) {
    fresh();
    // Much of a page often arrives after this script.
    new MutationObserver(() => { planned ||= +setTimeout(seek, 500); }).observe(document, { childList: true, subtree: true });
  }

  const MARK = "[data-frondsight-lead]", asked = (element: HTMLElement) => lead(element.dataset.frondsightLead, details(element));

  const run = (command: string, ...args: any[]) => {
    if (command === "track" && typeof args[0] === "string") send(args[0], args[1]);
    else if (command === "lead") lead(args[0], args[1]);
    else if (command === "identify") {
      const next = args[0] || {}, text = (value: unknown) => (value === undefined || value === null ? undefined : String(value)), u = text(next.userId), a = text(next.accountId);
      const changed = u !== uid || a !== aid || next.accountProps;
      uid = u; aid = a;
      if (changed && (uid || aid)) send("$identify", next.accountProps);
    } else if (command === "reset") { uid = aid = undefined; if (vid) { vid = undefined; store(s => s.removeItem(KEY)); } }
    else if (command === "page") {
      at = args.length ? undefined : location;
      // An address that is missing or broken is no reason to fall back on the address bar. Nothing is sent from that page then.
      if (args[0]) try { at = new URL(args[0], location.origin); } catch { /* broken */ }
      page(true);
    } else if (command === "consent") {
      if (args[0] && !nav.globalPrivacyControl) {
        if (vid) return;
        vid = id(); justAgreed = 1; store(s => s.setItem(KEY, vid!));
        // Moves the visit that is already going on to the new id.
        if (last) send("$ping");
      } else { vid = justAgreed = undefined; store(s => s.removeItem(KEY)); }
    }
  };

  const queued = w.frondsight?.q || [];
  const api: Api = Object.assign(run, { loaded: true });
  syncApi();
  w.frondsight = api;
  for (const args of queued) run(...(Array.from(args) as [string]));

  if (data.auto !== "false") {
    const later = () => setTimeout(() => { at = location; page(); }, 0);
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method];
      history[method] = function (...args: any) { const result = original.apply(this, args); later(); return result; };
    }
    addEventListener("popstate", later);
    // Back to a page that the browser kept as it was: no script runs again, but it is a new view.
    addEventListener("pageshow", event => { if (event.persisted) page(true); });
    page();
  }

  const UTM_MAP: [string, string][] = [["us", "utm_source"], ["um", "utm_medium"], ["uc", "utm_campaign"], ["ut", "utm_content"], ["ux", "utm_term"]];
  const clicked = (event: MouseEvent) => {
    if (event.button > 1) return;
    const target = event.target as Element | null, near = (what: string) => target?.closest?.(what) as HTMLElement | null | undefined, marked = near("[data-frondsight-event]"), link = near("a[href]") as HTMLAnchorElement | null;
    if (event.type === "click") {
      if (marked) send(marked.dataset.frondsightEvent!, details(marked));
      const wish = near(MARK), way = link && /^(?:tel|sms|(mailto)):[^?]/.exec(link.href);
      // Around a form or a calendar the mark waits until that is done. A click on the text beside it says nothing.
      if (wish) { if (near("a,button,input") && !wish.matches("form") && !wish.querySelector("form,iframe")) asked(wish); }
      else if (way && wants("leads")) lead(way[1] ? "Email" : "Phone");
    }
    if (!link || !/^https?:$/.test(link.protocol)) return;
    if (bridgeHosts.length && hostIn(bridgeHosts, link.hostname) && (marketingVisit || visit)) {
      const url = new URL(link.href), given = url.searchParams;
      if (!given.has("_fsv")) given.set("_fsv", marketingVisit || visit);
      if (attribution) for (const [short, param] of UTM_MAP) if (attribution[short] && !given.has(param)) given.set(param, attribution[short]);
      link.href = url.href;
    }
    const polar = link.hostname === "buy.polar.sh";
    if (on("payments") && (polar || link.hostname === "buy.stripe.com" || "frondsightPay" in link.dataset) && (aid || visit)) {
      const url = new URL(link.href), given = url.searchParams, name = (polar ? "" : "client_") + "reference_id";
      // An id of the shop's own stays.
      if (/^(fs_visit_|$)/.test(given.get(name) || "")) { given.set(name, aid || visit); link.href = url.href; }
    }
    const file = /[^/]*\.(pdf|zip|docx?|xlsx?|pptx?|csv|dmg|exe|msi|pkg|apk|mp[34]|mov|txt|rar|7z|gz|epub|ics)$/i.exec(link.pathname);
    if (file && wants("downloads")) send("file_downloaded", { file: scrub(file[0]), type: file[1].toLowerCase() });
    else if (link.hostname !== location.hostname && wants("outbound")) send("outbound_link_clicked", { to: link.hostname });
  };
  document.addEventListener("click", clicked, true);
  document.addEventListener("auxclick", clicked, true);
  document.addEventListener("submit", event => {
    const form = event.target as HTMLFormElement, wish = form.closest(MARK) as HTMLElement | null, field = form.querySelector("[name=frondsight_visit]") as HTMLInputElement | null;
    // With this hidden field, a form hands the name of the visit to your server, and the visit can be credited later.
    if (field) field.value = marketingVisit || visit;
    if (wish) asked(wish);
    if (wants("forms")) send("form_submitted", { form: form.getAttribute("id") || form.getAttribute("name") || undefined });
  }, true);

  // Calendars and forms from other services live in a frame of their own, and tell the page when somebody is done:
  // Calendly, Cal.com and HubSpot meetings; then HubSpot forms, Typeform and Tally.
  const done = (kind: string, inside: (wish: HTMLElement) => unknown) => {
    const wish = [...document.querySelectorAll<HTMLElement>(MARK)].find(inside);
    if (wish) asked(wish); else if (wants("leads")) lead(kind);
  };
  addEventListener("message", event => {
    const told = event.data || {}, text = typeof told === "string" ? told : [told.event, told.eventName, told.type, told.meetingBookSucceeded].join();
    const said = /calendly\.event_scheduled|bookingSuccessful|,,,true$|(onFormSubmitted|form-submit|Tally\.FormSubmitted)/.exec(text);
    if (said) done(said[1] ? "Form" : "Booking", wish => [...wish.querySelectorAll("iframe")].some(frame => frame.contentWindow === event.source));
  });
  addEventListener("hs-form-event:on-submission:success", () => done("Form", wish => wish.querySelector("[data-form-id]")));

  // One small message when the page is hidden, so the time on the last page is known.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && last) send("$ping"); });
})();
