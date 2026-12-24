/** The first line keeps calls that are made before the script has loaded. It also means that they never fail when a blocker stops the script. */
export const QUEUE = `window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }`;
export const scriptTag = (origin: string, siteId: string, extra = "") => `<script defer src="${origin}/f.js" data-site="${siteId}"${extra}></script>`;
export const snippet = (origin: string, siteId: string, extra = "") => `<script>${QUEUE}</script>\n${scriptTag(origin, siteId, extra)}`;
/** On a tag that loads the script from a name of the customer's own. Without it, the browser would send us the cookies that their site sets for their whole domain. */
export const OWN_NAME = ["crossorigin", "anonymous"] as const;
