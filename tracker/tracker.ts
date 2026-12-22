/**
 * The tracking script. No cookies and nothing stored on the device, unless the page calls frondsight("consent", true).
 * URLs are scrubbed here before they are sent, and once more on the server.
 */
type Api = ((command: string, ...args: any[]) => void) & { q?: IArguments[]; loaded?: boolean };

(() => {
  const w = window as Window & { frondsight?: Api };
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script || w.frondsight?.loaded) return;
  const site = script.dataset.site;
  if (!site) { console.warn("[frondsight] data-site is missing on the script tag."); return; }
  const endpoint = script.dataset.api || new URL("/api/e", script.src).href;
  const manual = script.dataset.auto === "false";
  const nav = navigator as Navigator & { webdriver?: boolean; globalPrivacyControl?: boolean };
  const store = (fn: (s: Storage) => string | null | void) => { try { return fn(localStorage) || undefined; } catch { return undefined; } };
  const KEY = "frondsight_id";

  let uid: string | undefined, aid: string | undefined, vid = store(s => s.getItem(KEY)), lastPath = "", referrer = document.referrer;

  const muted = () => nav.webdriver || !!store(s => s.getItem("frondsight_ignore")) || (!script.dataset.local && /^(localhost|127\.|\[::1\]|.*\.local$)/.test(location.hostname)) || location.protocol === "file:";
  const id = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""));

  /** Ids, tokens and addresses never leave the page, and neither does the query string. */
  const path = () => location.pathname.split("/").map(part => {
    let text = part;
    try { text = decodeURIComponent(part); } catch { /* keep as is */ }
    return /@/.test(text) ? ":redacted" : /^[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}$/i.test(text) || /^\d{4,}$/.test(text) || /^[0-9a-f]{16,}$/i.test(text) || (text.length >= 20 && !/[-_.]/.test(text)) || (text.length >= 16 && /\d/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text)) ? ":id" : part;
  }).join("/");

  const send = (name: string, props?: object) => {
    if (muted()) return;
    const query = new URLSearchParams(location.search), tag = (key: string) => query.get(key)?.slice(0, 120) || undefined;
    let from: string | undefined;
    // Only the host of the referring page is of use, so only the host is sent.
    try { from = referrer ? new URL(referrer).origin : undefined; } catch { /* not a URL */ }
    let zone: string | undefined;
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* old browser */ }
    const body = JSON.stringify({
      s: site, n: name, u: location.origin + path(), r: from, p: props, uid, aid, vid, tz: zone, w: innerWidth, k: id(),
      us: tag("utm_source") || tag("ref"), um: tag("utm_medium"), uc: tag("utm_campaign"), ut: tag("utm_content"), ux: tag("utm_term"),
      ci: ["gclid", "msclkid", "fbclid", "ttclid"].find(key => query.has(key)),
    });
    // text/plain keeps this a simple request, so the browser sends no preflight.
    if (!nav.sendBeacon?.(endpoint, new Blob([body], { type: "text/plain" }))) fetch(endpoint, { method: "POST", body, keepalive: true, mode: "no-cors" }).catch(() => {});
  };

  const page = () => {
    const now = path();
    if (now === lastPath) return;
    lastPath = now;
    send("$pageview");
    // Inside a single page app the document's referrer never changes, so it only counts for the first view.
    referrer = "";
  };

  const run = (command: string, ...args: any[]) => {
    if (command === "track" && typeof args[0] === "string") send(args[0], args[1]);
    else if (command === "identify") {
      const next = args[0] || {}, u = next.userId ?? undefined, a = next.accountId ?? undefined;
      const changed = u !== uid || a !== aid || next.accountProps;
      uid = u === undefined ? undefined : String(u); aid = a === undefined ? undefined : String(a);
      if (changed && (uid || aid)) send("$identify", next.accountProps);
    } else if (command === "reset") { uid = aid = undefined; if (vid) { vid = undefined; store(s => s.removeItem(KEY)); } }
    else if (command === "page") { lastPath = ""; page(); }
    else if (command === "consent") {
      if (args[0] && !nav.globalPrivacyControl) { vid = vid || id(); store(s => s.setItem(KEY, vid!)); }
      else { vid = undefined; store(s => s.removeItem(KEY)); }
    }
  };

  const queued = w.frondsight?.q || [];
  const api: Api = Object.assign((command: string, ...args: any[]) => run(command, ...args), { loaded: true });
  w.frondsight = api;
  for (const args of queued) run(...(Array.from(args) as [string]));

  if (!manual) {
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method];
      history[method] = function (...args: any) { const result = original.apply(this, args); setTimeout(page, 0); return result; };
    }
    addEventListener("popstate", () => setTimeout(page, 0));
    if ((document as any).prerendering) document.addEventListener("prerenderingchange", page, { once: true }); else page();
  }

  document.addEventListener("click", event => {
    const target = (event.target as Element | null)?.closest?.("[data-frondsight-event]") as HTMLElement | null;
    if (!target) return;
    const props: Record<string, string> = {};
    for (const [key, value] of Object.entries(target.dataset)) if (key.startsWith("frondsightProp") && value) { const name = key.slice(14); props[name.charAt(0).toLowerCase() + name.slice(1)] = value; }
    send(target.dataset.frondsightEvent!, props);
  }, true);

  // One small beacon when the page is hidden, so the time on the last page is known.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && lastPath) send("$ping"); });
})();
