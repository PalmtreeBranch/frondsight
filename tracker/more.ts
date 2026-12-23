import { AGAIN, CLICK_IDS } from "../lib/ingest/names.ts";
import { shareOf, timeOf, watch } from "./seen.ts";
import { HANDED, Tell, type More } from "./tell.ts";

/**
 * What few pages need, in a file of its own: /f-more.js. The first file loads it when the tag, the address or the page asks for
 * something in here, and says with `Tell` what is going on.
 *
 * A browser keeps each file for up to a day, so an older first one can meet a newer second one. What is handed over keeps its
 * order and its meaning, new things go to the end, and what this file does not know it gives back as it came.
 */
type Send = (name: string, props?: object) => void;

/** What the server answered, in words for whoever tries it out. "Arrived" is all that a page may learn: anybody can ask from here how a site stands. */
const ANSWERS: Record<string, string> = {
  ok: "arrived.",
  bot: "was left out, because this browser looks like a program.",
  host: "was left out.",
  invalid: "was turned away.",
  "unknown-site": "was turned away. No site has the id in data-site.",
  "wrong-key": "was turned away. The address in data-api belongs to another site.",
  "too-large": "was turned away, because it is too long.",
  "rate-limited": "was turned away, because too much came from this address at once.",
  "site-full": "was turned away, because too much came from this site at once.",
  busy: "was turned away, because the server has too much to do.",
  again: "waits until somebody looks at this page for a second or touches it.",
};
const FILE = /[^/]*\.(pdf|zip|docx?|xlsx?|pptx?|csv|dmg|exe|msi|pkg|apk|mp[34]|mov|txt|rar|7z|gz|epub|ics)$/i;
/** What is handed over from one host to another: whose site, the id, and when. */
const PASS = /^([\w-]*)_([A-Za-z0-9-]{16,40})_([0-9a-z]+)$/, LASTS = 120_000;
/** The same as the page of an app that has its pages behind #. */
const PAGE = /\/frondsight_id_[\w-]+$/;

export default function second(send: Send, data: Record<string, string | undefined>, run: (command: string, ...args: any[]) => unknown, scrub: (path: string) => string, details: (element: HTMLElement) => object, /** The address is one for trying things out, and the tag does not say that it counts. */ local: boolean, handed?: string): More {
  const w = window as any, nav = navigator as Navigator & { webdriver?: boolean; globalPrivacyControl?: boolean };
  const tried = <T>(what: () => T): T | undefined => { try { return what(); } catch { /* there is none then */ } };
  const kept = (key: string) => tried(() => localStorage.getItem("frondsight_" + key)) || undefined;
  const on = (key: string) => key in data && data[key] !== "false", wants = (what: string) => (data.track || "").includes(what);
  const say = (text: string, ...about: unknown[]) => console.info(`[frondsight] ${text}`, ...about);
  /** Whether a page view went out before this file was there. */
  const late = !!w.frondsight.visit;
  const hooks: Record<string, (...given: any[]) => any> = {};

  // For whoever sets it up.
  if (!data.site) console.warn("[frondsight] data-site is missing on the script tag.");
  /** This page is in a frame of another site, and the tag does not say that it counts there. */
  const frame = !on("frames") && !tried(() => top!.location.href);
  if (local && data.site && !kept("ignore") && !nav.webdriver && !frame) say('Visits here are not counted. Add data-local="true" to the script tag to try it out.');
  else if (/[?&]frondsight=(ignore|count)\b/.test(location.search)) say(`Visits from this browser are ${kept("ignore") ? "left out" : "counted"}.`);
  if (on("debug")) {
    hooks[Tell.Quiet] = (name: string) => say(`${name} was not sent. ${!data.site ? "data-site is missing on the script tag."
      : kept("ignore") ? "This browser was told not to count. Open the page with ?frondsight=count to change that."
      : nav.webdriver ? "A program steers this browser."
      : local ? "This address is one for trying things out. Add data-local=\"true\" to count it."
      : frame ? "This page is in a frame of another site. Add data-frames to count it."
      : 'The page said that nothing may be sent from it, with frondsight("page", null).'}`);
    // A server that passes the visits on by itself can keep its answers from a page on another address, or leave out what we said.
    const abroad = data.api && tried(() => new URL(data.api!, location.href).origin) !== location.origin;
    const none = abroad ? "got no answer. A blocker in this browser or the network stopped it, or the server in data-api keeps its answers from other sites, and then it arrived all the same." : "did not arrive. A blocker in this browser or the network stopped it.";
    hooks[Tell.Answer] = (message: { n: string }, answer?: Response) => {
      const why = answer && tried(() => decodeURIComponent(answer.headers.get("x-frondsight-why") || "")), word = answer && (answer.status === AGAIN ? "again" : answer.headers.get("x-frondsight"));
      say(`${message.n} ${!answer ? none : ANSWERS[word || ""] || (!answer.ok ? `was answered with ${answer.status}.` : word ? ANSWERS.ok : "went out. The server in data-api does not pass on what became of it.")}${why ? ` ${why}` : ""}`, message);
    };
  }

  // One person on several hosts. Each of them keeps an id of its own, so a click from one to the other brings it along.
  const without = (address: string) => address.split(HANDED)[0];
  /**
   * Takes the id out of the address and out of the notes that a router keeps in the history, or it comes back with them. Next.js
   * hears of another address only when its own mark is not among these notes, so that goes out for a moment. Where there is
   * nothing to take out, the history is left alone.
   */
  const tidy = (notes: any) => tried(() => {
    const address = without(location.href), tidied = notes && notes.constructor === Object ? { ...notes } : undefined;
    let changed = address !== location.href || notes !== history.state;
    for (const key in tidied) {
      const note = tidied[key], rest = typeof note === "string" ? without(note).replace(PAGE, "/") : note;
      if (key === "__NA") delete tidied[key]; else if (rest !== note) tidied[key] = rest; else continue;
      changed = true;
    }
    if (changed) history.replaceState(tidied || notes, "", address);
    if (tidied && notes.__NA && !history.state.__NA) history.replaceState({ ...tidied, __NA: notes.__NA }, "");
    // An app that has its pages behind # may have looked there before, and found none of that name. It looks again when it hears that the address changed.
    const now = { oldURL: location.href, newURL: location.href };
    if (on("hash") || /^#!?\//.test(location.hash)) for (const event of [new PopStateEvent("popstate", { state: history.state }), new HashChangeEvent("hashchange", now)]) dispatchEvent(event);
  });
  const hosts = (data.hosts || "").split(/[\s,]+/).map(one => tried(() => new URL(one.replace(/^(https?:\/\/)?(\*?\.)?/, "http://")).hostname) || "").filter(one => /\../.test(one)), ours = (host: string | undefined) => !!host && hosts.some(one => host === one || host.endsWith(`.${one}`));
  const lent = (address: string) => {
    const url = tried(() => new URL(address, location.href)), id = kept("id");
    return url && id && /^http/.test(url.protocol) && url.hostname !== location.hostname && ours(url.hostname) ? `${without(url.href)}#frondsight_id_${data.site}_${id}_${Date.now().toString(36)}` : address;
  };
  /** An id came along after the page had been counted. The next message says so, and the page goes over to the id. */
  let behind = false;
  hooks.link = lent;
  if (handed) {
    const [, site, id, time] = PASS.exec(handed) || [], since = Date.now() - parseInt(time, 36), from = tried(() => new URL(document.referrer).hostname), no = () => kept("ignore") || nav.globalPrivacyControl || w.frondsight.no;
    const why = site !== data.site ? "It comes from a page with another data-site." : !from ? "The browser does not say which page linked here." : !ours(from) ? `data-hosts does not name ${from}.`
      : !(since > -LASTS && since < LASTS) ? "It is older than two minutes." : kept("id") ? "This browser has one of its own." : no() ? "This visitor said no here." : "";
    if (!why) {
      tried(() => localStorage.setItem("frondsight_id", id));
      behind = late && !!kept("id");
    }
    // A moment later, because a no of the page is heard after this.
    if (on("debug")) setTimeout(() => say(`An id came along from another domain. ${kept("id") === id ? "This visitor is the same on both." : `It was not taken. ${why || (no() ? "This visitor said no here." : "This browser keeps nothing.")}`}`), 1);
    // A browser that was faster than the script looked for a part with the longer name. It goes to the right one now, which takes the notes away.
    const notes = history.state, part = without(location.hash).slice(1);
    if (part && !document.querySelector(":target") && document.getElementById(tried(() => decodeURIComponent(part)) || part)) location.replace(without(location.href));
    tidy(notes);
  }
  // Addresses whose last part names a part of the page. What looks like more than a name is never sent: a search or a key can stand there.
  let counted = late && without(location.hash), left = 20;
  hooks[Tell.Path] = (path: string, hash: string) => {
    // A router that read the address before can write it back later. It goes out again, but not for ever: nobody shall quarrel with a page about its address.
    if (left && without(location.href) !== location.href) { left--; tidy(history.state); }
    const name = without(hash), part = data.hash === "all" && /^#(?!\/)([\w.\/-]{1,60})$/.exec(name);
    if (name !== hash) path = path.replace(PAGE, "") || "/";
    if (name !== counted) counted = false;
    return part && counted === false ? `${path}%23${scrub(part[1])}` : path;
  };
  if (hosts.length) {
    /** A link or a form has the id for one second. Not shorter, because some pages go there a moment later by themselves. A link that is copied afterwards has nothing in it. */
    const lend = (from: Element | null, name: "href" | "action") => {
      const before = from && from.getAttribute(name), there = before && tried(() => new URL(before, document.baseURI).href), address = there && lent(there);
      if (!address || address === there) return;
      from.setAttribute(name, address);
      setTimeout(() => { if (from.getAttribute(name) === address) from.setAttribute(name, before); }, 1_000);
    };
    const clicked = (event: MouseEvent) => { const target = event.target as Element; if (event.button < 2 && target.closest) lend(target.closest("a[href]"), "href"); };
    addEventListener("click", clicked, true); addEventListener("auxclick", clicked, true); addEventListener("submit", event => lend(event.target as Element, "action"), true);
  }

  // What the marks of an ad say, for the ad accounts that take a file with them. It leaves the browser only after a yes.
  let ids: Record<string, string> | undefined, brought = !on("clickIds");
  hooks[Tell.Message] = (message: Record<string, unknown>, at: URL | Location) => {
    if (!ids && !brought) for (const [name, value] of new URLSearchParams(at.search)) { const known = CLICK_IDS.find(one => one === name.toLowerCase()); if (known && value) (ids ||= {})[known] = value; }
    const bring = ids && !brought && message.vid;
    if (bring) brought = true;
    if (behind && message.vid) { behind = false; message = { ...message, vn: 2 }; }
    return bring ? { ...message, ids } : message;
  };

  if (wants("forms")) addEventListener("submit", event => { const form = event.target as HTMLFormElement; send("form_submitted", { form: form.getAttribute("id") || form.getAttribute("name") || undefined }); }, true);
  hooks[Tell.Away] = (link: HTMLAnchorElement) => {
    const file = wants("downloads") && FILE.exec(link.pathname);
    if (file) send("file_downloaded", { file: scrub(file[0]), type: file[1].toLowerCase() });
    // A click from one of the site's hosts to another is no way out.
    return file || (link.hostname !== location.hostname && ours(link.hostname)) ? undefined : link;
  };

  const parts = watch("[data-frondsight-seen]", ({ dataset }) => ({ share: shareOf(dataset.frondsightSeenShare), after: timeOf(dataset.frondsightSeenAfter, 1_000, 1_000) }), element => send(element.dataset.frondsightSeen!, details(element)));
  hooks[Tell.Look] = parts.look; hooks[Tell.View] = parts.anew;

  // The page view was faster than this file, and what it should have brought has to reach the server while the visit goes on. A moment later, because the first file does not ask this one before it is done here.
  if (behind || (late && !brought && kept("id") && CLICK_IDS.some(name => new URLSearchParams(location.search).has(name)))) Promise.resolve().then(() => send("$ping"));
  return (what, ...given) => {
    if (hooks[what]) return hooks[what](...given);
    // Other scripts take the name of an event right there, and without a word nobody would find out why it is missing.
    if (on("debug") && typeof what === "string") say(`frondsight("${what}") does nothing. An event is counted with frondsight("track", "${what}").`);
    return given[0];
  };
}
