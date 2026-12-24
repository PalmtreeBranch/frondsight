import { aimEvent, AIMS, readAim } from "../aim.ts";
import { sql } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { tend } from "../domain/certificate.ts";
import { addName, nameOf, removeName } from "../domain/names.ts";
import { domainReport } from "../domain/report.ts";
import { WHY } from "../ingest/left-out.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { skippedOf } from "../ingest/skipped.ts";
import { CLOSE_DAYS } from "../billing/plans.ts";
import { currencyOf, DOMAINS, endSite, hostnamesOf, siteName, storeSite, timezoneOf } from "../workspace/sites.ts";
import { object } from "./args.ts";
import type { By, Change, Report } from "./types.ts";
import { Wrong } from "./wrong.ts";

/** One site as programs look after it: its settings, its own names, and what is saved for it. */
const text = (description: string) => ({ type: "string", description });
const NOBODY = "It is about the site and not about visitors.";

/** The settings that a program can give a site. The rest belongs to a person who sees what it does to the reports. */
export const SITE_FIELDS = {
  name: text("What it is called here, up to 60 characters."), domains: { type: "array", items: { type: "string" }, description: `The domains it is on, such as ["example.com"], ${DOMAINS} at most. Subdomains count along. Visits from others are not let in.` },
  timezone: text("Where its days begin and end, such as Europe/Stockholm."), currency: text("Three letters, such as EUR. All amounts are counted in it."),
};
const CONVERT = { type: "boolean", description: "Whether amounts in other currencies are converted into that of the site and counted. When not, they stand apart and are in no sum." };
/** Runs what reads one field, and says which field it was when it could not. What the database says about itself is no sentence for a program. */
export function read<T>(field: string, work: () => T): T {
  const said = (error: unknown): never => { throw error instanceof Error && error.name === "Error" && !("code" in error) && !(error instanceof Wrong) ? new Wrong("wrong_value", error.message, { field }) : error; };
  try { const value = work(); return value instanceof Promise ? value.catch(said) as T : value; } catch (error) { return said(error); }
}
export function domainsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > DOMAINS || value.some(one => typeof one !== "string" || !one.trim())) throw new Wrong("wrong_value", `domains must be a list of 1 to ${DOMAINS} domains, such as ["example.com"].`, { field: "domains" });
  const domains = read("domains", () => value.flatMap(one => { const [host] = hostnamesOf(one); return host ? [host] : []; }));
  // Every page would send its visits here, and none of them would be let in.
  const odd = domains.find(host => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && host !== "localhost"); if (odd || !domains.length) throw new Wrong("wrong_value", `"${odd ?? value[0]}" is not a domain.`, { field: "domains" });
  return [...new Set(domains)];
}
/** Anything else than true and false would switch off what somebody meant to switch on. */
const yesOrNo = (field: string, value: unknown): boolean => { if (typeof value !== "boolean") throw new Wrong("wrong_value", `${field} must be true or false.`, { field }); return value; };
const settingsOf = (site: Site) => ({ name: site.name, domains: site.hostnames, timezone: site.timezone, currency: site.currency, convert: site.convert, aim: site.aim });
const own = (by: By) => ({ person: by.person ?? null, all: by.all === true });
const often = (site: Site) => { if (!limits.connect.allow(limitKey(site))) throw new Wrong("busy", "That was often enough for now. Try again in a minute."); };

export const siteChanges: Change[] = [
  {
    name: "change_site", title: "Change a site", right: "manage", input: object({ ...SITE_FIELDS, convert: CONVERT, aim: text(`What the site is there for, which stands first on its pages: ${Object.keys(AIMS).join(", ")}, or event: and the name of an event. none takes it away.`) }),
    description: "Changes the name, the domains, the time zone, the currency, whether others are converted into it, or the aim of a site. It leaves what you do not send. domains replaces the whole list. Another time zone cuts the days anew, and another currency counts all amounts again, also the old ones.",
    async run(site, { name, domains, timezone, currency, convert, aim }, _, { dry }) {
      const wanted = {
        ...(name === undefined ? {} : { name: read("name", () => siteName(name)) }), ...(domains === undefined ? {} : { hostnames: domainsOf(domains) }), ...(timezone === undefined ? {} : { timezone: await read("timezone", () => timezoneOf(timezone)) }),
        ...(currency === undefined ? {} : { currency: read("currency", () => currencyOf(currency)) }), ...(convert === undefined ? {} : { convert: yesOrNo("convert", convert) }), ...(aim === undefined ? {} : { aim: aim === "none" ? null : readAim(aim) }),
      };
      if (!Object.keys(wanted).length) throw new Wrong("missing", "Give at least one field to change.");
      if (wanted.aim === null && aim !== "none") throw new Wrong("wrong_value", `aim must be one of ${Object.keys(AIMS).join(", ")}, none, or event: and the name of an event.`, { field: "aim", known: [...Object.keys(AIMS), "none"] });
      const after = { ...site, ...wanted } as Site, changed = Object.keys(settingsOf(site)).filter(key => JSON.stringify(settingsOf(site)[key as "name"]) !== JSON.stringify(settingsOf(after)[key as "name"]));
      if (dry) return { dry: true, would: changed.length ? "change" : "nothing", changed, ...settingsOf(after) };
      if (changed.length) await storeSite(site, wanted);
      return { changed, ...settingsOf(after) };
    },
  },
  {
    name: "delete_site", title: "Delete a site", right: "delete", destroys: true, evenLocked: true, input: object({ confirm: text("The name of the site, exactly as it is written.") }, ["confirm"]),
    description: "Deletes a site with everything that was counted there. A service closes it at once and keeps it for seven days, in which somebody can ask to have it back. An install of your own deletes it for good at that moment.",
    async run(site, { confirm }, by, { dry }) {
      if (confirm !== site.name) throw new Wrong("wrong_value", "Write the name of the site into confirm.", { field: "confirm" });
      const goneAfter = hosted() ? CLOSE_DAYS : 0;
      if (!dry) await endSite(site, `${by.kind === "key" ? "The key" : "The app"} ${by.name}`);
      return { deleted: { id: site.id, name: site.name }, goneAfterDays: goneAfter, ...(dry ? { dry: true } : {}) };
    },
  },
  {
    name: "add_name", title: "Add a custom domain", right: "share", input: object({ name: text("A name below one of the domains of the site, such as stats.example.com.") }, ["name"]),
    description: "Lets the script load from a name of the site's own, so that fewer blockers stop it. The answer has the DNS record that somebody has to set. Everything after that goes on by itself, and get_domain says how it stands.",
    async run(site, { name }, by, { dry }) {
      if (typeof name !== "string") throw new Wrong("wrong_value", "name must be a text.", { field: "name" });
      const { person, all } = own(by); if (dry) { const { takesNames } = await domainReport(site); if (!takesNames) throw new Wrong("switched_off", "This install does not take names of your own."); return { dry: true, would: "add", name }; }
      often(site); const added = await read("name", () => addName(site, person!, name, all)); await tend(site.id, added, 5_000);
      const { names } = await domainReport(site); return { ...names.find(one => one.name === added)! };
    },
  },
  {
    name: "remove_name", title: "Remove a custom domain", right: "share", destroys: true, input: object({ name: text("Which name, from get_domain.") }, ["name"]),
    description: "Takes a name off the list of a site. Pages whose script still loads from it send no more visits, so change the tag first.",
    async run(site, { name }, _, { dry }) {
      const row = typeof name === "string" ? await nameOf(site.id, name.toLowerCase()) : undefined;
      if (!row) throw new Wrong("not_found", "This site has no such name. get_domain lists the names there are.", { field: "name" });
      if (!dry) await removeName(site.id, row.name);
      return { removed: row.name, ...(dry ? { dry: true } : {}) };
    },
  },
];

export const siteReports: Report[] = [
  {
    name: "list_links", title: "Saved links", right: "read", everybody: NOBODY, input: object({}), output: {},
    description: "The links with campaign tags that somebody saved, the newest first. get_breakdown with by=whole_link says what each of them brought.",
    run: async site => (await sql(`select id, name, url, utm_source as source, utm_medium as medium, utm_campaign as campaign, utm_content as content, utm_term as term, created_at as added from frondsight.links where site_id = $1 order by created_at desc, id limit 1000`, [site.id])),
  },
  {
    name: "list_exclusions", title: "What is not counted", right: "read", everybody: NOBODY, input: object({}), output: {},
    description: "Pages, countries and sites that are left out of every report, and how much that was in the last 30 days. Network addresses are left out too, and only their number is said, because an address can be a person.",
    async run(site) {
      const { paths = [], countries = [], hosts = [], addresses = [] } = site.left_out ?? {}, counted = await skippedOf(site.id, 30);
      return { pages: paths, countries, referrers: hosts, addresses: addresses.length, leftOut: Object.values(WHY).flatMap(why => { const hits = counted.find(row => row.why === why)?.hits; return hits ? [{ why, hits }] : []; }), open: `${publicUrl()}/${site.id}/settings?tab=exclusions` };
    },
  },
];
export const aimSaid = (aim: string | null): string | null => (aimEvent(aim) ? `The event ${aimEvent(aim)}` : aim && Object.hasOwn(AIMS, aim) ? AIMS[aim as keyof typeof AIMS] : null);
