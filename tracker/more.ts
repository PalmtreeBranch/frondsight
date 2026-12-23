import { AGAIN, CLICK_IDS } from "../lib/ingest/names.ts";
import { shareOf, timeOf, watch } from "./seen.ts";
import { Tell, type More } from "./tell.ts";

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
/** The id of a visitor who agreed, on its way to another host of the site: whose site, the id, and when. It comes last, so apps that read their page from behind # still find it. */
const HANDED = /#fs=([\w-]*)\.([A-Za-z0-9-]*)\.([0-9a-z]*)$/, LASTS = 120_000;

export default function second(send: Send, data: Record<string, string | undefined>, run: (command: string, ...args: any[]) => unknown, scrub: (path: string) => string, details: (element: HTMLElement) => object, muted: () => unknown): More {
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
  const local = !tried(() => top!.location.href) || kept("ignore") || nav.webdriver ? false : !!muted() && !!data.site;
  if (local) say('Visits here are not counted. Add data-local="true" to the script tag to try it out.');
  else if (/[?&]frondsight=(ignore|count)\b/.test(location.search)) say(`Visits from this browser are ${kept("ignore") ? "left out" : "counted"}.`);
  if (on("debug")) {
    hooks[Tell.Quiet] = (name: string) => say(`${name} was not sent. ${!data.site ? "data-site is missing on the script tag."
      : kept("ignore") ? "This browser was told not to count. Open the page with ?frondsight=count to change that."
      : nav.webdriver ? "A program steers this browser."
      : local ? "This address is one for trying things out. Add data-local=\"true\" to count it."
      : !tried(() => top!.location.href) && !on("frames") ? "This page is in a frame of another site. Add data-frames to count it."
      : 'The page said that nothing may be sent from it, with frondsight("page", null).'}`);
    hooks[Tell.Answer] = (message: { n: string }, answer?: Response) => {
      const why = answer && tried(() => decodeURIComponent(answer.headers.get("x-frondsight-why") || "")), word = answer && (answer.status === AGAIN ? "again" : answer.headers.get("x-frondsight"));
      say(`${message.n} ${!answer ? "did not arrive. A blocker in this browser or the network stopped it." : ANSWERS[word || ""] || (answer.ok ? ANSWERS.ok : `was answered with ${answer.status}.`)}${why ? ` ${why}` : ""}`, message);
    };
  }

  // Addresses whose last part names a part of the page. What looks like more than a name is never sent: a search or a key can stand there.
  if (data.hash === "all") {
    let counted = late ? location.hash : undefined;
    hooks[Tell.Path] = (path: string, hash: string) => {
      const part = /^#(?!\/)([\w.\/-]{1,60})$/.exec(hash);
      if (hash !== counted) counted = undefined;
      return part && counted === undefined ? `${path}%23${scrub(part[1])}` : path;
    };
  }

  // One person on several hosts. Each of them keeps an id of its own, so a click from one to the other brings it along.
  const hosts = (data.hosts || "").split(/[\s,]+/).map(one => tried(() => new URL(one.replace(/^(https?:\/\/)?(\*?\.)?/, "http://")).hostname) || "").filter(one => /\../.test(one)), ours = (host: string | undefined) => !!host && hosts.some(one => host === one || host.endsWith(`.${one}`));
  const lent = (address: string) => {
    const url = tried(() => new URL(address, location.href)), id = kept("id");
    return url && id && /^http/.test(url.protocol) && url.hostname !== location.hostname && ours(url.hostname) ? `${url.href.replace(HANDED, "")}#fs=${data.site}.${id}.${Date.now().toString(36)}` : address;
  };
  let agreed = false;
  hooks.link = lent;
  if (hosts.length) {
    const [mark, site, id, time] = HANDED.exec(location.hash) || [];
    if (mark) {
      // Taken out before anything is counted, so nobody copies it from the address bar.
      history.replaceState(history.state, "", location.href.replace(HANDED, ""));
      const said = kept("id") || kept("ignore") || nav.globalPrivacyControl || w.frondsight.no, since = Date.now() - parseInt(time, 36);
      if (!said && site === data.site && /^[A-Za-z0-9-]{16,40}$/.test(id) && since > -LASTS && since < LASTS && ours(tried(() => new URL(document.referrer).hostname))) {
        tried(() => localStorage.setItem("frondsight_id", id));
        agreed = !!kept("id");
      }
      // The browser looked for a part with the longer name.
      if (/^#(?!!?\/)./.test(location.hash)) location.replace(location.href);
    }
    const lend = (event: MouseEvent) => {
      const target = event.target as Element, link = target.closest && target.closest("a[href]") as HTMLAnchorElement | null;
      if (!link || event.button > 1) return;
      const before = link.getAttribute("href")!, address = lent(link.href);
      if (address === link.href) return;
      link.href = address;
      // Not at once, because some pages go there a moment later by themselves. A link that is copied afterwards has nothing in it.
      setTimeout(() => { if (link.href === address) link.setAttribute("href", before); }, 1_000);
    };
    addEventListener("click", lend, true); addEventListener("auxclick", lend, true);
  }

  // What the marks of an ad say, for the ad accounts that take a file with them. It leaves the browser only after a yes.
  let ids: Record<string, string> | undefined, brought = !on("clickIds");
  hooks[Tell.Message] = (message: Record<string, unknown>, at: URL | Location) => {
    if (!ids && !brought) for (const [name, value] of new URLSearchParams(at.search)) { const known = CLICK_IDS.find(one => one === name.toLowerCase()); if (known && value) (ids ||= {})[known] = value; }
    const bring = ids && !brought && message.vid;
    if (bring) brought = true;
    return { ...message, ...(agreed && message.vid ? { vn: 1 } : {}), ...(bring ? { ids } : {}) };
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
  if (late && (agreed || (!brought && kept("id") && CLICK_IDS.some(name => new URLSearchParams(location.search).has(name))))) Promise.resolve().then(() => send("$ping"));
  return (what, ...given) => {
    if (hooks[what]) return hooks[what](...given);
    // Other scripts take the name of an event right there, and without a word nobody would find out why it is missing.
    if (on("debug") && typeof what === "string") say(`frondsight("${what}") does nothing. An event is counted with frondsight("track", "${what}").`);
    return given[0];
  };
}
