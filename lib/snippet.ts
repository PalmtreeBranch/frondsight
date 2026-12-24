/** The first line keeps calls that are made before the script has loaded. It also means that they never fail when a blocker stops the script. */
export const QUEUE = `window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }`;
/** What a content security policy calls that line. It holds for every install and every site, because the line is always the same. */
export const QUEUE_HASH = "sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=";
/**
 * How the browser fetches the script. Behind one that says `defer`, every script of the page that is no `async` one waits, and an app does
 * not start for as long as we do not answer. Only where a visitor brings an id along behind "#" does it have to be so: the script takes
 * the id out before an app reads its address.
 */
export const fetching = (hosts?: unknown) => (hosts ? "defer" : "async");
export const scriptTag = (origin: string, siteId: string, extra = "") => `<script ${fetching(/ data-hosts=/.test(extra))} src="${origin}/f.js" data-site="${siteId}"${extra}></script>`;
export const snippet = (origin: string, siteId: string, extra = "") => `<script>${QUEUE}</script>\n${scriptTag(origin, siteId, extra)}`;
/** On a tag that loads the script from a name of the customer's own. Without it, the browser would send us the cookies that their site sets for their whole domain. */
export const OWN_NAME = ["crossorigin", "anonymous"] as const;
