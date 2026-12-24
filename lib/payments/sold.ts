/**
 * "Only some products": one account can take the money for several sites, and then each of them counts its own. This file
 * asks for nothing, so whatever reads payments, stores them or shows the settings can use it.
 */

/** What a person ticked. A product that stands in neither list came later, and does not count until somebody says so. */
export interface Chosen { products: string[]; not: string[]; /** Whether payments count that name no product. */ nameless: boolean }
/** Every product that was seen at the account so far: its id over there, and its name. */
export type Sold = Record<string, string | null>;

/** Who asks: a member, and whether they are in for every site of the workspace. */
export interface Chooser { id: string; all: boolean }
/** An account can sell for sites that not everybody here may open. So what it sells is named to whoever gave its key, `by`, and to those who are in for every site, and only they choose from it. */
export const mayChoose = ({ id, all }: Chooser, by: string | null): boolean => all || id === by;
export const choosesWords = (name: string): string => `Only whoever connected ${name}, or an editor or an admin who is in for every site, can choose its products.`;

/** So many are kept. Whoever sells more makes a product for every sale, and nobody ticks those one by one. */
export const MOST = 500;

/** Which of these are new, or have another name by now. Null when there is nothing to write down. */
export function newlySold(sold: Sold, products: readonly { id: string | null; name: string | null }[]): Sold | null {
  const found = new Map<string, string | null>();
  let room = MOST - Object.keys(sold).length;
  for (const { id, name } of products) {
    if (!id) continue;
    const known = found.get(id) ?? (Object.hasOwn(sold, id) ? sold[id] : undefined);
    if (known === undefined && !found.has(id)) { if (room-- > 0) found.set(id, name); }
    else if (name && known !== name) found.set(id, name);
  }
  return found.size ? Object.fromEntries(found) : null;
}

/** Those that came after somebody chose, so nobody has said yet whether they count here. */
export const undecided = (sold: Sold, chosen: Chosen | null): string[] => (chosen ? Object.keys(sold).filter(id => !chosen.products.includes(id) && !chosen.not.includes(id)) : []);

/** What somebody sent off: these stood in the form, and those of them were ticked. With everything ticked nothing is left out, and then what is new counts by itself. */
export function chosenFrom(sold: Sold, shown: readonly string[], ticked: readonly string[], nameless: boolean): Chosen | null {
  const here = Object.keys(sold).filter(id => shown.includes(id)), products = here.filter(id => ticked.includes(id)), not = here.filter(id => !ticked.includes(id));
  return nameless && !not.length ? null : { products, not, nameless };
}

/** For the settings: what there is to choose from, and how it stands. */
export interface Choice {
  products: { id: string; name: string | null; counts: boolean; /** It came after somebody chose, so nobody has said yet whether it counts. */ fresh: boolean }[];
  /** Whether payments count that name no product. */ nameless: boolean;
  /** Everything counts, and so does what is still to come. */ all: boolean;
  /** There are more than are kept here. */ crowded: boolean;
  /** Somebody chose something else, and what came before is still as it was. It is put right at this moment at the earliest. */ due: Date | null;
}
/** Null where there is nothing to choose between. `apart` says that payments without a product are common there, so one product is enough for that. */
export function choiceOf({ sold, chosen, again_at, counts }: { sold: Sold; chosen: Chosen | null; again_at: Date | null; counts: { chose?: boolean } }, apart: boolean): Choice | null {
  const all = Object.entries(sold), fresh = new Set(undecided(sold, chosen));
  if (!chosen && all.length < (apart ? 1 : 2)) return null;
  const products = all.map(([id, name]) => ({ id, name, counts: !chosen || chosen.products.includes(id), fresh: fresh.has(id) }));
  products.sort((a, b) => Number(a.name === null) - Number(b.name === null) || (a.name ?? a.id).localeCompare(b.name ?? b.id, "en", { numeric: true }) || (a.id < b.id ? -1 : 1));
  return { products, nameless: !chosen || chosen.nameless, all: !chosen, crowded: products.length >= MOST, due: counts.chose ? again_at : null };
}
