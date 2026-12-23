import type { Right } from "../auth/roles.ts";
import type { Site } from "../core/sites.ts";
import type { Filters } from "../query/filters.ts";
import type { Range } from "../query/range.ts";

/** A table to download: a list of a page, whole, and as it is filtered there. */
export interface Table {
  right: Right;
  /** For what is true now, whatever the period says. */ now?: true;
  rows(site: Site, range: Range, query: Record<string, string>, filters: Filters): Promise<{ head: string[]; rows: unknown[][] }>;
}
