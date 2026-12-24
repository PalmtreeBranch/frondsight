import { count } from "./tracker.ts";

/**
 * /f.js: counts with what its own tag says. The browser knows the tag only while this file runs.
 *
 * The tag says `async`, so no script of the page waits for a server that does not answer. The browser can then run this file while
 * the page still arrives, and code further down may say that nothing is to be sent from here. So it begins where `defer` would have
 * begun: once the page is there, before the scripts that waited for it.
 */
const tag = document.currentScript as HTMLScriptElement | null, begin = () => count(tag);
if (document.readyState === "loading") document.addEventListener("readystatechange", begin); else begin();
