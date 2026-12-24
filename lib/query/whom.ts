import { Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import type { Viewer } from "../share/view.ts";
import { ask } from "./ask.ts";
import { askedOf, isPeople, peopleSql, testsOf, withFound, type Filters } from "./filters.ts";

/** So many ids go along with every question of a page, which is about a megabyte. With more, the condition stays in each question, where Postgres joins it. That takes longer: the questions about money ask for everybody who ever paid up to six times. */
const MOST = 30_000;

/**
 * Looks up once whom the filters about people let through, such as everybody who ever paid, because a page asks ten questions
 * about the same people. Gives back the same filters with the answer. Whoever forgets this gets the same numbers, only later.
 * An answer is kept for a minute, and on its own for everybody who may see different things.
 */
export async function whom(site: Pick<Site, "id">, viewer: Pick<Viewer, "accounts" | "money">, filters: Filters): Promise<Filters> {
  const tests = testsOf(filters).filter(({ key }) => isPeople(key));
  if (!tests.length) return filters;
  const found = await Promise.all(tests.map(async item => [askedOf(item), await kept(site.id, `whom ${viewer.accounts} ${viewer.money} ${askedOf(item)}`, 60, async () => {
    const params = new Params(), rows = await ask<{ key: string }>(site.id, `select distinct key from (${peopleSql(params, params.add(site.id), item)}) k limit ${MOST + 1}`, params.values);
    return rows.length > MOST ? null : rows.map(row => row.key);
  })] as const));
  return withFound(filters, new Map(found.flatMap(([asked, keys]) => (keys ? [[asked, keys]] : []))));
}
