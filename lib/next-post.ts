import type { SourceBy } from "./query/attribution.ts";
import { sourceName } from "./services.ts";

/** The places where somebody writes post after post, and what each is called in the builder of links (links.ts). */
const POSTS: Record<string, { place: string; name: string }> = { X: { place: "x", name: "X" }, LinkedIn: { place: "linkedin", name: "LinkedIn" }, Reddit: { place: "reddit", name: "Reddit" } };
export type NextPlace = { place: string; name: string };
export const NEXT_PLACES: NextPlace[] = Object.values(POSTS);
/** Whether one row of a list of sources is such a place, however it is written there. */
export function nextPost(by: SourceBy | string, value: string): NextPlace | null {
  if (by !== "service" && by !== "referrer" && by !== "utm_source") return null;
  const name = sourceName(value);
  return Object.hasOwn(POSTS, name) ? POSTS[name] : null;
}
