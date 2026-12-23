/** The places of the app that a guide names, such as `**Settings → Tracking**`, as the part of an address below a site. */
const PLACES: Record<string, Record<string, string>> = {
  Settings: Object.fromEntries(Object.entries({ Site: "site", Tracking: "install", Database: "database", Payments: "stripe", Exclusions: "exclusions", Bots: "bots", Sharing: "sharing", Claude: "claude", Notifications: "notifications", Team: "team", Server: "server" }).map(([label, tab]) => [label, `settings?tab=${tab}`])),
  Sources: { "Search terms": "sources?view=search", "Campaign links": "sources?view=links", "Ad spend": "sources?view=spend", "Channel rules": "sources?view=rules" },
  Leads: { "Set up": "leads?view=setup" }, Revenue: { "Recurring revenue": "revenue?view=recurring" },
};
/** What somebody who can only read finds in the settings. */
const FOR_VIEWERS = ["Tracking", "Claude", "Team"];
/** What is not in the settings of a service: its people stand on the page of the workspace, and its server is not theirs. */
const OWN_INSTALL = ["Team", "Server"];

/** Where it is, for whoever reads. Nothing when the words name no such place, or one that this reader does not have. */
export function placeOf(said: string, { hosted, editor }: { hosted: boolean; editor: boolean }): string | undefined {
  const [page, part] = said.split(/\s*(?:→|>|,)\s*/), place = Object.hasOwn(PLACES, page) && Object.hasOwn(PLACES[page], part ?? "") ? PLACES[page][part] : undefined;
  return page === "Settings" && ((hosted && OWN_INSTALL.includes(part)) || (!editor && !FOR_VIEWERS.includes(part))) ? undefined : place;
}
