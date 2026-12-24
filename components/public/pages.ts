/** The pages of a hosted install that search engines may list. Everything else stays out, as on every other install. */
export const PUBLIC_PAGES: readonly string[] = ["/", "/pricing", "/docs", "/guides", "/compare", "/news", "/bots", "/terms", "/privacy", "/dpa"];
/** The same for every chapter of the documentation, every version and every bot. The search stays out, because every word would be a page of its own, and so do the copies for programs, by either of their addresses. */
export const isPublic = (path: string) => PUBLIC_PAGES.includes(path) || /^\/docs(?!\/(?:search|text)(?:$|\/))(?:\/[\w-]+){1,2}$|^\/news\/\d+\.\d+\.\d+$|^\/(?:bots|guides|compare)\/[\w-]+$/.test(path);
/** The first words on the front page, and on the picture that a chat shows next to a link. */
export const TITLE = "See where your paying customers come from, and where the others stop";
