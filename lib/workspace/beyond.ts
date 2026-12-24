import { can, RIGHTS, within, type Right, type Role } from "../auth/roles.ts";

/**
 * What somebody made in a workspace and what goes on without them: a key opens, a link shows, an address gets messages. Pure,
 * so the question before a change and the change itself go by the same rules. What there is of it comes from left.ts.
 */

export type LeftKind = "key" | "link" | "widget" | "address" | "notes";
export interface Left {
  id: string; kind: LeftKind;
  /** Such as: Key “Nightly copy”. */ name: string;
  /** Where it counts, when it was used last, and what ends with it. */ about: string;
  /** The page where it can be ended. Null when its site is deleted. */ href: string | null;
  /** Null for every site, also those to come. */ sites: string[] | null; rights: Right[];
  /** The key of the same person that it ends with. */ madeWith: string | null;
}
/** A place in a workspace. No list of sites means every one of them. */
export interface Reach { role: Role; sites: string[] | null }

export const reaches = ({ sites }: Reach, site: string): boolean => sites === null || sites.includes(site);
/** Whoever has a say over the workspace itself is in for every site of it, so there is nothing to choose. */
export const everywhere = (role: Role): boolean => can(role, "people");
/** The list that a place gets. A site that is deleted can still come back, and nobody can choose it, so whoever was in for it by name stays so. */
export const sitesNext = (before: string[] | null, chosen: string[] | null, open: string[]): string[] | null => (chosen === null ? null : [...open.filter(id => chosen.includes(id)), ...(before ?? []).filter(id => !open.includes(id))]);

/** What it can do for somebody in this place. Null when that is nothing. */
export function does({ sites, rights }: Pick<Left, "sites" | "rights">, place: Reach): { sites: string[] | null; rights: Right[] } | null {
  const has = { rights: within(rights, place.role), sites: sites === null ? place.sites : sites.filter(id => reaches(place, id)) };
  return has.rights.length && (has.sites === null || has.sites.length) ? has : null;
}
/**
 * What the question before a change is about: everything, when somebody goes, and otherwise what is past their reach from then
 * on. Keys ask their maker each time, so one that still does something for them stays theirs and does no more than that. What
 * was past their reach before this change is not part of it, and neither is a key that does nothing already: nobody can be using
 * it. A key that ends with another one of the list is named there.
 */
export function asksAbout(all: Left[], before: Reach, next: Reach | null): Left[] {
  const asked = all.filter(one => (next ? does(one, before) && !does(one, next) : one.kind !== "key" || does(one, before))), ids = new Set(asked.map(one => one.id));
  return asked.filter(({ madeWith }) => !madeWith || !ids.has(madeWith));
}

/** One and two sites by their names, more of them as a number. */
export const named = (names: string[]): string => (names.length > 2 ? `${names.length} sites` : names.join(" and "));
const or = new Intl.ListFormat("en-GB", { type: "disjunction" }), small = (text: string) => text[0].toLowerCase() + text.slice(1);
/** What each key that goes on no longer does, one sentence for each. `site` gives the name of a site that somebody can open. */
export function lessOf(all: Left[], before: Reach, next: Reach, site: (id: string) => string | undefined): string[] {
  return all.filter(({ kind }) => kind === "key").flatMap(one => {
    const was = does(one, before), is = does(one, next);
    if (!was || !is) return [];
    const lost = was.rights.filter(right => !is.rights.includes(right)), narrow = is.sites !== null && (was.sites === null || is.sites.length < was.sites.length);
    const said = [narrow && `works only for ${named(is.sites!.map(id => site(id)).filter(name => name !== undefined))}`, lost.length > 0 && `can no longer ${or.format(lost.map(right => small(RIGHTS[right].label)))}`].filter(Boolean);
    return said.length ? [`${one.name} ${said.join(" and ")}.`] : [];
  });
}
