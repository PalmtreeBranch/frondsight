/**
 * The part in the browser: switching messages on and off, and the last overview for when there is no network. It takes nothing
 * from the server's code. `save`, `renew` and `forget` hand something to an action, and throw an error with words for the page.
 */
const KEPT = "frondsight-push", DAY = 86_400_000;
let worker: ServiceWorkerRegistration | undefined;

/** Whether it was opened from the home screen, as an app. */
export const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
/** An iPad says that it is a Mac. */
export const applePhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const ready = async () => (worker ??= "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/") : undefined);
/** Null when there is none, and undefined where messages are there and do not work, such as in a private window of Firefox. */
const current = async () => { try { return (await (await ready())?.pushManager?.getSubscription()) ?? null; } catch { return undefined; } };
const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** What was saved last: for whom, and when. Storage can be closed or full, and then every start counts as the first one. */
const last = (): { endpoint?: string; person?: string; at?: number } => { try { return JSON.parse(localStorage.getItem(KEPT) ?? "{}") ?? {}; } catch { return {}; } };
const remember = (kept: object | null) => { try { if (kept) localStorage.setItem(KEPT, JSON.stringify(kept)); else localStorage.removeItem(KEPT); } catch { /* Then the server is asked again next time. */ } };

/**
 * At every start of the app, for whoever is signed in. `key` is `pushKey()`, and `person` the id of the member. `renew` hands
 * the address to `renewDevice`, at most once a day while nothing changed, and gives back whether the device is still on the list.
 * When the server cannot be asked it throws, and nothing has changed.
 */
export async function startPush({ key, person, renew }: { key: string; person: string; renew(address: PushSubscriptionJSON, was?: string): Promise<boolean> }): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  worker = await navigator.serviceWorker.ready;
  const sub = await current(), made = sub?.options.applicationServerKey, before = last();
  if (!sub) return remember(null);
  if (before.endpoint === sub.endpoint && before.person === person && Date.now() - (before.at ?? 0) < DAY) return;
  // Made for another pair of keys it is worth nothing any more, and stands in the way of a new one.
  if ((made && base64url(made) !== key) || !(await renew(sub.toJSON(), before.endpoint))) { await sub.unsubscribe(); return remember(null); }
  remember({ endpoint: sub.endpoint, person, at: Date.now() });
}

/** "install": an iPhone in Safari, where messages need the home screen first. "blocked": only the settings of the browser help. "never": this browser cannot do it. */
export async function pushState(): Promise<"install" | "blocked" | "off" | "on" | "never"> {
  if (!(await ready())?.pushManager || !("Notification" in window)) return applePhone() && !installed() ? "install" : "never";
  if (Notification.permission === "denied") return "blocked";
  const sub = await current();
  return sub ? "on" : sub === null ? "off" : "never";
}

const NO: Record<string, string> = {
  NotAllowedError: "This browser does not let FrondSight send messages. Allow them in its settings, then try again.",
  AbortError: "The browser could not reach the service that carries its messages. Try again later.",
  InvalidStateError: "Messages were on here for another FrondSight. Reload the page, then try again.",
};
/**
 * Call it from the tap itself, with nothing to wait for before it, because Safari only asks then. `save` hands the address to
 * `addDevice`. When that fails, the browser lets go of its address, so both sides always say the same.
 */
export async function turnOn({ key, person, save }: { key: string; person: string; save(address: PushSubscriptionJSON): Promise<unknown> }): Promise<void> {
  if (!worker?.pushManager) throw new Error("Messages are not ready yet. Reload the page, then try again.");
  const sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch((error: unknown) => { throw new Error(NO[(error as DOMException)?.name] ?? "This browser cannot switch messages on."); });
  try { await save(sub.toJSON()); } catch (error) { await sub.unsubscribe(); throw error; }
  remember({ endpoint: sub.endpoint, person, at: Date.now() });
}
/** `forget` hands the address to `forgetDevice`. One of the two is enough: a message finds no row then, or no browser that takes it. */
export async function turnOff(forget: (endpoint: string) => Promise<unknown>): Promise<void> {
  const sub = await current();
  remember(null);
  if (!sub) return;
  const [told, gone] = await Promise.allSettled([forget(sub.endpoint), sub.unsubscribe()]);
  if (told.status === "rejected" && gone.status === "rejected") throw told.reason;
}

/** The sums of an overview, as they stand on the page. No ids and no names of accounts: this stays on the device, also when it is lost. */
export interface KeptOverview { person: string; site: { id: string; name: string }; period: string; at: number; figures: { label: string; value: string; change?: string }[] }
const tell = async (message: object) => { (await ready())?.active?.postMessage(message); };
/** Whenever an overview was drawn. The one before goes. */
export const keepOverview = (overview: KeptOverview) => tell({ type: "keep", overview });
/** At every start, with the ids of all sites that somebody sees now. The copy goes when it is of another person or of another site. */
export const checkOverview = (person: string, sites: string[]) => tell({ type: "check", person, sites });
export const forgetOverview = () => tell({ type: "forget" });
/**
 * Before signing out, or the next person at this browser reads the messages and the kept sums. It throws nothing, and a browser
 * that does not answer holds nobody up. What it gives back is for `forgetDevice`, in the same action that ends the session:
 * Next sends one action after the other, so one of its own that hangs would hold up signing out.
 */
export async function letGo(most = 2_000): Promise<string | undefined> {
  let { endpoint } = last();
  remember(null);
  await Promise.race([Promise.allSettled([turnOff(async address => { endpoint = address; }), forgetOverview()]), new Promise(done => setTimeout(done, most))]);
  return endpoint;
}

/** Chrome lets a button of ours ask whether to put the app on the home screen. `show` gets what the tap has to call. Safari never says this, so the steps are written out there. */
export function onInstallable(show: (ask: () => void) => void): () => void {
  const heard = (event: Event) => { event.preventDefault(); show(() => (event as Event & { prompt(): void }).prompt()); };
  addEventListener("beforeinstallprompt", heard);
  return () => removeEventListener("beforeinstallprompt", heard);
}
