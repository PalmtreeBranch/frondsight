import type { Site } from "@/lib/core/sites.ts";
import { visitsSinceText } from "@/lib/history/words.ts";
import { costsFrom } from "@/lib/meanings.ts";
import type { Range } from "@/lib/query/range.ts";
import { ui } from "./ui";

/** Stands on every page that is made of single visits and events, when its period begins before the first of them that is still kept. Without it a quiet beginning would look like one. */
export function VisitsSince({ site, range }: { site: Site; range: Pick<Range, "from"> }) {
  const text = visitsSinceText(site, range.from);
  return text && <p className={ui.hint}>{text}</p>;
}

/** Stands below what ads cost and brought, when costs came before the first visit, or money before the first cost. `since` is what the report says, and `early` a text for the rest. */
export function CostsSince({ site, since, early }: { site: Pick<Site, "timezone">; since?: Date | null; early?: string | 0 | null }) {
  return <>{since && <p className={ui.hint}>{costsFrom(new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: site.timezone }).format(since))}</p>}{!!early && <p className={ui.hint}>{early}</p>}</>;
}
