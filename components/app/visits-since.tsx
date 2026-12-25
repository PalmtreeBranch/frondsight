import type { Site } from "@/lib/core/sites.ts";
import { visitsSinceText } from "@/lib/history/words.ts";
import type { Range } from "@/lib/query/range.ts";
import { ui } from "./ui";

/** Stands on every page that is made of single visits and events, when its period begins before the first of them that is still kept. Without it a quiet beginning would look like one. */
export function VisitsSince({ site, range }: { site: Site; range: Pick<Range, "from"> }) {
  const text = visitsSinceText(site, range.from);
  return text && <p className={ui.hint}>{text}</p>;
}
