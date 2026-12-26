import { DOC_PATHS } from "../../lib/docs-list.ts";

/** The pages of a hosted install that search engines may list. Everything else stays out, as on every other install. */
export const PUBLIC_PAGES: readonly string[] = ["/", "/pricing", "/docs", ...DOC_PATHS, "/terms", "/privacy", "/dpa"];
/** The first words on the front page, and on the picture that a chat shows next to a link. */
export const TITLE = "See where your paying customers come from, and where the others stop";
