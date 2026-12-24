import second from "./more.ts";
import { HANDED, Tell, type More } from "./tell.ts";

/**
 * The tracking script. No cookies and nothing stored on the device, unless the visitor agreed.
 * URLs are scrubbed here before they are sent, and once more on the server.
 *
 * It has to stay small, so this file has what nearly every page needs, and `more.ts` the rest. `lib/ingest/names.ts` lists all that
 * can stand on the tag and on other elements, and docs/tracking.md says what it does.
 *
 * Where an address can hold a secret, frondsight("page", "/booking?utm_source=news") says what to count in its place, and
 * frondsight("page", null) that nothing may be sent from this page. Both hold until the next page view.
 */
type Api = ((command: string, ...args: any[]) => any) & { q?: IArguments[]; loaded?: boolean; visit?: string; /** The page said that the visitor did not agree. The second file asks for it. */ no?: unknown };
/** Set by scripts/build-tracker.mjs. True in the file for sites that pass the script on by themselves: it holds both, because they pass on only one. */
declare const WHOLE: boolean;

/** Where the settings stand: the tag on the page. */
export type Tag = { src: string; dataset: Record<string, string | undefined> };

export const count = (script: Tag | null) => {
  const w = window as any, old = w.frondsight || {};
  if (!script || old.loaded) return;
  const data = script.dataset, beside = (file: string) => new URL(file, script.src).href, nav = navigator as Navigator & { webdriver?: boolean; globalPrivacyControl?: boolean };
  const tried = <T>(what: () => T): T | undefined => { try { return what(); } catch { /* there is none then */ } };
  /** What stands on the device. A second word is written there, and an empty one takes it away. */
  const store = (key: string, value?: string): string | undefined => tried(() => { const kept = localStorage; key = "frondsight_" + key; return (value ? kept.setItem(key, value) : value == null ? kept.getItem(key) : kept.removeItem(key)) as string; }) || undefined;
  const on = (key: string) => key in data && data[key] !== "false";
  const wants = (what: string) => (data.track || "").includes(what);

  let uid = "", aid = "", justAgreed: 1 | undefined, over: 1 | undefined, quiet: 1 | undefined, looked: 2 | undefined, last = "", visit = "", ready = false;
  /** The page that everything is counted on: what the address bar says, unless the site gave another address. */
  let at: URL | Location | undefined = location;
  /** How this page was reached. It counts until the visitor moves on. */
  let entry: Record<string, string | undefined> = {};
  /** Asks the second file, or gives back what it is given. */
  let more: More = (_what, value) => value;

  // A file that somebody opens from their disk has no host at all.
  const local = !on("local") && /^$|^127\.|^\[::1|(^|\.)(local(host)?|test)$/.test(location.hostname);
  const muted = () => !at || !data.site || nav.webdriver || store("ignore") || local || !(on("frames") || tried(() => top!.location.href));
  const id = () => crypto.getRandomValues(new Uint32Array(4)).join("");
  /** Ids, tokens and addresses never leave the page, and neither does the query string. A year stays: the address of a post often has one. */
  const scrub = (path: string) => path.split("/").map(part => {
    const text = tried(() => decodeURIComponent(part)) || part;
    return /@/.test(text) ? ":redacted" : /^([\da-f]{8}-?([\da-f]{4}-?){3}[\da-f]{12}|(?!(19|20)..$)\d{4,}|[\da-f]{16,}(-\d+)?|[^-_.]{20,})$/i.test(text) || (text.length >= 16 && /\d/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text)) ? ":id" : part;
  }).join("/");

  /**
   * The address with the campaign and the number of a checkout. For the first page view it is the one where the visitor arrived: an app can
   * have moved on, or tidied up its address, before this script was there, and the browser still knows it, with what stands behind #.
   */
  const where = () => tried(() => last || at !== location ? "" : performance.getEntriesByType("navigation")[0].name) || at!.href;
  /** The site that linked here, and the campaign in the address. */
  const arrival = () => {
    const query = new URL(where()).searchParams, tag = (key: string) => query.get(key) || undefined;
    // The mark of an ad platform. Only its name is sent. The last one in the address was added by the place the visitor came from.
    const mark = [...query.keys()].filter(key => /^((g|y|tt|tw|fb)clid|[gw]braid|gad_source|msclkid|li_fat_id|rdt_cid|sccid|epik)$/i.test(key)).pop();
    return {
      // Where the site keeps to itself which page linked here, the browser still knows that it was one of its own: the page before this
      // one is there, and its address is hidden. So it is after a reload and a step back, and not when somebody types an address.
      r: tried(() => new URL(document.referrer).origin) || tried(() => w.navigation.entries()[w.navigation.currentEntry.index - 1].url === null ? location.origin : undefined),
      us: tag("utm_source") || tag("ref") || tag("via") || tag("source"), um: tag("utm_medium") || (tag("utm_source") || tag("ref") ? undefined : tag("via") && "partner"),
      uc: tag("utm_campaign"), ut: tag("utm_content"), ux: tag("utm_term"), ci: mark,
      // The campaign's number. Google puts it on every ad, and a link that somebody copied from an ad and posted elsewhere still has it.
      ui: tag("utm_id") || (/^[gw]/.test(mark!) ? tag("gad_campaignid") : undefined),
    };
  };
  const here = (): string => { const { pathname, hash } = at!, route = on("hash") && /^#!?\/([^?#]+)/.exec(hash); return more(Tell.Path, route ? `${pathname.replace(/\/$/, "")}/${route[1]}` : pathname, hash); };

  const held: any[] = [];
  const post = (message: any) => {
    const body = JSON.stringify(message), endpoint = data.api || beside("/api/e");
    // A plain text request that outlives the page and brings no cookies. A beacon always brings them, and the usual block lists
    // stop every beacon to another domain while the browser says it was sent. Only browsers that lack keepalive still use one.
    if ("keepalive" in Request.prototype) fetch(endpoint, { method: "POST", body, keepalive: true, credentials: "omit" }).then(answer => {
      more(Tell.Answer, message, answer);
      // The server wants it once more as soon as somebody really looks at the page: AGAIN in lib/ingest/names.ts.
      if (answer.status === 205 && !message.g && !held[9] && held.push(message) && looked) look();
    }, () => more(Tell.Answer, message));
    else nav.sendBeacon(endpoint, body);
  };
  /** Somebody looks at the page: it was in view for a second, or was touched. One that was opened behind another had no width until now. */
  const look = () => { looked = 2; for (const message of held.splice(0)) post({ ...message, g: 1, w: innerWidth }); };
  const send = (name: string, props?: object, key = id(), own?: object) => {
    start();
    if (muted()) return more(Tell.Quiet, name);
    post(more(Tell.Message, {
      s: data.site, n: name, u: location.origin + scrub(here()), p: props, up: own, uid: uid || undefined, aid: aid || undefined, vid: store("id"), vn: justAgreed, end: over, g: looked, tz: tried(() => Intl.DateTimeFormat().resolvedOptions().timeZone), w: innerWidth, k: key, ...entry,
    }, at));
  };

  const page = (again?: boolean) => {
    if (!at) return;
    const now = here();
    if (now === last && !again) return;
    entry = last ? {} : arrival();
    // The number of the checkout that somebody comes back from. Nothing else looks like one of these three, and whatever else stands there stays here. The server takes the name off.
    entry.co = (/(checkout_id=[\da-f]{8}-|_ptxn=txn_|=cs_(live|test)_)[\w-]+/.exec(where()) || "")[0];
    last = now;
    const key = id();
    // Names this page view. Send it along with a signup or a payment, and the visit behind it is credited.
    api.visit = visit = `fs_visit_${key}`;
    send("$pageview", undefined, key);
    over = entry.co = undefined;
    more(Tell.View);
  };

  const lead = (kind?: unknown, props?: object) => send("lead", { ...props, kind });
  /** What an element says next to its name: data-frondsight-prop-plan="pro" becomes plan: "pro". */
  const details = (element: HTMLElement) => {
    const props: Record<string, string> = {}, all = element.dataset;
    for (const key in all) if (/^frondsightProp./.test(key) && all[key]) props[key[14].toLowerCase() + key.slice(15)] = all[key]!;
    return props;
  };
  const MARK = "[data-frondsight-lead]", asked = (element: HTMLElement) => lead(element.dataset.frondsightLead, details(element));
  const forget = () => { justAgreed = undefined; store("id", ""); };

  /** What went into links here. By the next click it can be somebody else who is signed in. */
  const wrote: Record<string, unknown> = {};
  const calls: Record<string, (...args: any[]) => unknown> = {
    track: (name, props) => send(name, props),
    lead,
    identify(who) {
      who = who || {};
      // Some say 0 when nobody is there.
      const u = (who.userId || who.user_id || "") + "", a = (who.accountId || who.account_id || "") + "", news = u !== uid || a !== aid || who.accountProps || who.userProps;
      uid = u; aid = a;
      if (news && (u || a)) send("$identify", who.accountProps, undefined, who.userProps);
    },
    // It goes along with the next page view, and by itself when one was here before. Many sites say it at every load until they know who is there, so for a stranger it is told once.
    reset() {
      if (last && (uid || aid || !quiet)) send("$reset");
      if (uid || aid) forget();
      over = quiet = 1; uid = aid = "";
    },
    page(...args) {
      // An address that is missing or broken is no reason to fall back on the address bar. Nothing is sent from that page then.
      at = args.length ? args[0] && tried(() => new URL(args[0], location.origin)) : location;
      page(true);
    },
    consent(yes) {
      if (api.no = !yes || nav.globalPrivacyControl) forget();
      // The message moves the visit that is already going on to the new id.
      else if (!store("id") && !store("ignore")) { justAgreed = 1; store("id", id()); if (last) send("$ping"); }
    },
    ignore() { store("ignore", "1"); forget(); },
    count() { store("ignore", ""); },
    ignored: () => !!store("ignore"),
    // A link to a checkout takes along who comes, at Polar under another name than at Stripe. An id of the shop's own stays. Stripe
    // drops an id with other signs than these, or a longer one, without a word. Then the visit goes along, which knows whose it is.
    pay: (link, whose) => tried(() => {
      const url = new URL(link), name = /polar$|\.polar\.sh$/.test(whose || url.hostname) ? "reference_id" : "client_reference_id", who = /^[\w-]{1,200}$/.test(aid) ? aid : visit, before = url.searchParams.get(name);
      if (who && (wrote[before!] || !before || /^fs_visit_/.test(before))) url.searchParams.set(name, wrote[who] = who);
      return url.href;
    }) || link,
  };
  // What this file does not know, the second one may.
  const run = (command: string, ...args: any[]) => (calls[command] ? calls[command](...args) : more(command, ...args));
  const queue: any[] = [...(old.q || [])], api: Api = w.frondsight = (...args: [string]) => (ready ? run(...args) : void queue.push(args));
  api.loaded = true;

  const start = () => {
    // Loaded ahead of time, a page may never be looked at.
    if (ready || (document as any).prerendering) return;
    ready = true; entry = arrival();
    // Global Privacy Control wins over a yes, also over one from before it was switched on.
    if (nav.globalPrivacyControl || data.consent === "given") calls.consent(1);
    for (const args of queue) run(...(args as [string]));
    if (data.auto === "false") return;
    const later = () => setTimeout(() => { at = location; page(); });
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method];
      history[method] = function (...args: any) { const result = original.apply(this, args); later(); return result; };
    }
    addEventListener("popstate", later);
    // Back to a page that the browser kept as it was: no script runs again, but it is a new view.
    addEventListener("pageshow", event => { if (event.persisted) page(true); });
    page();
  };

  const clicked = (event: MouseEvent) => {
    if (event.button > 1) return;
    const near = (what: string) => tried(() => (event.target as Element).closest(what)) as HTMLElement | null, marked = near("[data-frondsight-event]"), link = near("a[href]") as HTMLAnchorElement | null;
    if (!event.button) {
      // A form counts when it is sent.
      if (marked && !marked.matches("form")) send(marked.dataset.frondsightEvent!, details(marked));
      const wish = near(MARK), way = link && /^(?:tel|sms|(mailto)):[^?]/.exec(link.href);
      // Around a form or a calendar the mark waits until that is done. A click on the text beside it says nothing.
      if (wish) { if (near("a,button,input") && !wish.matches("form") && !wish.querySelector("form,iframe")) asked(wish); }
      else if (way && wants("leads")) lead(way[1] ? "Email" : "Phone");
    }
    if (!link || !/^http/.test(link.href)) return;
    if (on("payments") && (link.dataset.frondsightPay != null || /^buy\.stripe\.com$|\.polar\.sh$/.test(link.hostname))) link.href = calls.pay(link.href, link.dataset.frondsightPay) as string;
    // Inside a product a link leads to a room, a chat or a file, and its address can open it. So with somebody signed in only the host is told.
    if (more(Tell.Away, link) && link.hostname !== location.hostname && wants("outbound")) send("outbound_link_clicked", { to: link.hostname, path: uid || aid ? undefined : scrub(link.pathname) });
  };
  const sent = (event: Event) => {
    const form = event.target as HTMLFormElement, wish = form.closest(MARK) as HTMLElement | null, field = form.querySelector("[name=frondsight_visit]") as HTMLInputElement | null, name = form.dataset.frondsightEvent;
    // With this hidden field, a form hands the name of the visit to your server, and the visit can be credited later.
    if (field) field.value = visit;
    if (wish) asked(wish);
    if (name) send(name, details(form));
  };

  // Calendars and forms from other services live in a frame of their own, and tell the page when somebody is done: Calendly, Cal.com
  // and HubSpot meetings; then HubSpot forms, Typeform and Tally. A newer form of HubSpot has no frame, and an event of its own.
  const heard = (event: MessageEvent) => {
    const told = event.data || {}, source = event.source;
    const said = /,,,true$|\.event_scheduled|bookingSuccessful|(form-submit|^hs|FormSubmitted)/.exec(event.type + (typeof told === "string" ? told : [told.event, told.eventName, told.type, told.meetingBookSucceeded]));
    if (!said) return;
    const wish = [...document.querySelectorAll<HTMLElement>(MARK)].find(wish => (source ? [...wish.querySelectorAll("iframe")].some(frame => frame.contentWindow === source) : wish.querySelector("[data-form-id]")));
    if (wish) asked(wish); else if (wants("leads")) lead(said[1] ? "Form" : "Booking");
  };

  let timer: ReturnType<typeof setTimeout>;
  // One small message when the page is hidden, so the time on the last page is known.
  const turned = () => {
    clearTimeout(timer);
    if (document.hidden) { start(); if (last || over) send("$ping"); }
    else timer = setTimeout(look, 1_000);
  };
  const listeners: Record<string, (event: any) => void> = {
    click: clicked, auxclick: clicked, submit: sent, message: heard, "hs-form-event:on-submission:success": heard,
    pointerdown: look, keydown: look, visibilitychange: turned, prerenderingchange: start,
  };
  for (const name in listeners) addEventListener(name, listeners[name], true);
  if (!document.hidden) turned();

  // Opening a page with ?frondsight=ignore leaves this browser out, and ?frondsight=count brings it back.
  const own = /[?&]frondsight=(ignore|count)\b/.exec(location.search);
  if (own) calls[own[1]]();

  // The id of a visitor who comes from another host of the site. It leaves the address right here, because most pages read what stands behind # after this script. The second file has the rest.
  const [address, handed] = location.href.split(HANDED);
  if (handed) history.replaceState(history.state, "", address);
  let asking: Promise<unknown> | undefined, planned: any;
  // In this order for good: a browser can keep an older file of the two for a day.
  const load = () => WHOLE || (asking ||= import(beside("f-more.js")).then(file => { more = file.default(send, data, scrub, details, local, handed); }, () => {}));
  // Much of a page often arrives after this script. All sites with such a mark need the second file, and so do buttons, tables and forms that open a checkout.
  const seek = () => { planned = 0; if (document.querySelector("[data-frondsight-seen]") || on("payments") && document.querySelector("[data-polar-checkout],.paddle_button,form,[publishable-key]")) load(); more(Tell.Look); };
  if (WHOLE) more = second(send, data, scrub, details, local, handed);
  new MutationObserver(() => { planned ||= setTimeout(seek, 500); }).observe(document, { childList: true, subtree: true });
  seek();
  const asks = JSON.stringify(data) + location.hash;
  if (handed || local || own || !data.site || /"(hosts|clickI|debug)|"all"|seen|down|forms/.test(asks)) load();
  // The first page view waits only where the second file has to look at the address before, and never longer than a second.
  if (!WHOLE && (handed || /"debug|"all".*}#./.test(asks))) { asking!.then(start); setTimeout(start, 1_000); } else start();
};
