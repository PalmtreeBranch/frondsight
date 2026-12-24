/** What a browser may know as well about the address of a website, before the server has looked at it (`website.ts`). */
export const NO_WEBSITE = "That is not the address of a website. Write it like example.com.";
/** What somebody has typed so far, as the name of a site: without https://, without www and whatever comes behind the domain. Nothing until it has a dot, as in "shop". */
export const hostIn = (typed: string): string => { const host = typed.trim().toLowerCase().replace(/^[a-z][a-z\d+.-]*:\/\//, "").replace(/[/?#:][^]*$/, "").replace(/^www\.(?=.*\.)/, ""); return /^[^\s.]+(\.[^\s.]+)+$/.test(host) ? host : ""; };
