/** The places of the app that a guide names, such as `**Settings → Tracking**`, as the part of an address below a site. */
const PLACES: Record<string, Record<string, string>> = {
  Settings: Object.fromEntries(Object.entries({ Site: "site", Tracking: "install", "Custom domain": "domain", Database: "database", Payments: "payments", Exclusions: "exclusions", Bots: "bots", Sharing: "sharing", "API and assistants": "api", Notifications: "notifications", Team: "team", Server: "server" }).map(([label, tab]) => [label, `settings?tab=${tab}`])),
  Sources: { "Search terms": "sources?view=search", "Campaign links": "sources?view=links", "Ad spend": "sources?view=spend", "Channel rules": "sources?view=rules" },
  Leads: { "Set up": "leads?view=setup" }, Revenue: { "Recurring revenue": "revenue?view=recurring" },
};
/** What somebody who can only read finds in the settings. */
const FOR_VIEWERS = ["Tracking", "Custom domain", "Payments", "API and assistants", "Team"];
/** What is not in the settings of a service: its people stand on the page of the workspace, and its server is not theirs. */
const OWN_INSTALL = ["Team", "Server"];
/** Tabs of a site and of a workspace that only an admin has. */
const FOR_ADMINS = ["Server", "Data"];

/** The tabs of a workspace, which only a service has. */
const OF_WORKSPACE: Record<string, string> = { Plan: "plan", People: "people", "Keys and apps": "keys", Data: "data" };

const partsOf = (said: string) => said.split(/\s*(?:→|>|,)\s*/);
/** Where it is, for whoever reads: `edits` for somebody who may change a site, and `runs` for an admin. Nothing when the words name no such place, or one that this reader does not have. */
export function placeOf(said: string, { hosted, edits, runs }: { hosted: boolean; edits: boolean; runs: boolean }): string | undefined {
  const [page, part] = partsOf(said), place = Object.hasOwn(PLACES, page) && Object.hasOwn(PLACES[page], part ?? "") ? PLACES[page][part] : undefined;
  return page === "Settings" && ((hosted && OWN_INSTALL.includes(part)) || (!edits && !FOR_VIEWERS.includes(part)) || (!runs && FOR_ADMINS.includes(part))) ? undefined : place;
}
/** The same for the pages that belong to no site, as whole addresses: the account of whoever is signed in, and on a service the prices and the workspace. */
export function pageOf(said: string, { hosted, member, workspace, runs = false }: { hosted: boolean; member: boolean; workspace?: string; runs?: boolean }): string | undefined {
  const [page, part] = partsOf(said);
  if (said === "Your account") return member ? "/account" : undefined;
  if (!hosted) return undefined;
  if (said === "Pricing") return "/pricing";
  return page === "Workspace" && workspace && Object.hasOwn(OF_WORKSPACE, part ?? "") && (runs || !FOR_ADMINS.includes(part)) ? `/workspace/${workspace}?tab=${OF_WORKSPACE[part]}` : undefined;
}
