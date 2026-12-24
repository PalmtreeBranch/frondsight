/**
 * Which page of the app somebody has open, and which chapter explains it. Help says so in the app, and a mail for help names the
 * page this way. A line for each page that has the menu, by its folder in `app/`, and one for each tab that has a chapter of its
 * own: `tests/docs-help.test.ts` goes through `app/` and through the chapters, and fails for a page without one.
 */
export interface About { /** What the page is called, as in its title. */ name: string; /** The chapter below `/docs/`, with a heading when one part of it is meant. */ at: string }

export const PAGES: Record<string, About> = {
  "/[site]": { name: "Overview", at: "reports#the-overview" },
  "/[site]/visits": { name: "Visits", at: "visits" },
  "/[site]/visits/[id]": { name: "One visit", at: "visits#one-visit" },
  "/[site]/live": { name: "Live", at: "live" },
  "/[site]/sources": { name: "Sources", at: "attribution" },
  "/[site]/sources?view=search": { name: "Sources, Search terms", at: "search-console" },
  "/[site]/sources?view=links": { name: "Sources, Campaign links", at: "tracking#campaign-tags" },
  "/[site]/sources?view=spend": { name: "Sources, Ad spend", at: "ads" },
  "/[site]/sources?view=rules": { name: "Sources, Channel rules", at: "attribution#channels" },
  "/[site]/leads": { name: "Leads", at: "attribution#leads" },
  "/[site]/leads?view=setup": { name: "Leads, Set up", at: "tracking#leads" },
  "/[site]/revenue": { name: "Revenue", at: "revenue" },
  "/[site]/revenue?view=recurring": { name: "Revenue, Recurring revenue", at: "attribution#recurring-revenue" },
  "/[site]/buyers": { name: "Buyers", at: "buyers" },
  "/[site]/bots": { name: "Bots", at: "bots" },
  "/[site]/funnels": { name: "Funnels", at: "funnels" },
  "/[site]/funnels/new": { name: "New funnel", at: "funnels#make-one" },
  "/[site]/funnels/[id]": { name: "One funnel", at: "funnels#read-one" },
  "/[site]/funnels/[id]/edit": { name: "Edit a funnel", at: "funnels#make-one" },
  "/[site]/retention": { name: "Retention", at: "retention" },
  "/[site]/journeys": { name: "Journeys", at: "retention#journeys" },
  "/[site]/events": { name: "Events", at: "events" },
  "/[site]/events/[name]": { name: "One event", at: "events#one-event" },
  "/[site]/accounts": { name: "Accounts", at: "accounts" },
  "/[site]/accounts/[id]": { name: "One account", at: "accounts#one-account" },
  "/[site]/notes": { name: "Notes", at: "notes" },
  "/[site]/alerts": { name: "Alerts", at: "alerts" },
  "/[site]/alerts/new": { name: "New alert", at: "alerts#make-an-alert" },
  "/[site]/alerts/[id]": { name: "One alert", at: "alerts" },
  "/[site]/alerts/[id]/edit": { name: "Edit an alert", at: "alerts#make-an-alert" },
  "/[site]/import": { name: "Bring your history", at: "history" },
  "/[site]/settings": { name: "Settings", at: "settings" },
  "/[site]/settings?tab=install": { name: "Settings, Tracking", at: "tracking" },
  "/[site]/settings?tab=domain": { name: "Settings, Custom domain", at: "own-domain" },
  "/[site]/settings?tab=database": { name: "Settings, Database", at: "database" },
  "/[site]/settings?tab=payments": { name: "Settings, Payments", at: "payments" },
  "/[site]/settings?tab=exclusions": { name: "Settings, Exclusions", at: "tracking#leave-your-own-visits-out" },
  "/[site]/settings?tab=bots": { name: "Settings, Bots", at: "bots#connect-your-site" },
  "/[site]/settings?tab=sharing": { name: "Settings, Sharing", at: "sharing" },
  "/[site]/settings?tab=api": { name: "Settings, API and assistants", at: "claude" },
  "/[site]/settings?tab=notifications": { name: "Settings, Notifications", at: "messages" },
  "/[site]/settings?tab=team": { name: "Settings, Team", at: "people" },
  "/[site]/settings?tab=server": { name: "Settings, Server", at: "settings#server" },
  "/sites": { name: "All sites", at: "reports#several-sites" },
  "/new": { name: "Add a site", at: "settings#site" },
  "/account": { name: "Your account", at: "settings#your-account" },
  "/workspace/new": { name: "New workspace", at: "settings#workspace" },
  "/workspace/[id]": { name: "Workspace, Plan", at: "settings#plan-and-invoices" },
  "/workspace/[id]?tab=people": { name: "Workspace, People", at: "people" },
  "/workspace/[id]?tab=data": { name: "Workspace, Data", at: "settings#your-data" },
};

/** A page as its kind. */
export interface Here extends About { /** Its address without what it is about: `/accounts/…`. */ kind: string }
const foldersOf = (path: string) => path.split("/").filter(Boolean), open = (folder: string) => folder.startsWith("[");

/**
 * Which page an address of the app leads to. What comes out names no customer, no visit and no filter, and it goes into a mail
 * as it is: out of what stands after the question mark only a tab that has a line here is kept.
 */
export function pageAt(pathname: string, search = ""): Here | undefined {
  const parts = foldersOf(pathname), asked = new URLSearchParams(search);
  // "/funnels/new" is a page of its own, and not the funnel called "new".
  const [path] = Object.keys(PAGES).filter(key => !key.includes("?") && foldersOf(key).length === parts.length && foldersOf(key).every((folder, i) => open(folder) || folder === parts[i])).sort((a, b) => a.split("[").length - b.split("[").length);
  if (path === undefined) return undefined;
  const tab = ["tab", "view"].map(name => `?${name}=${asked.get(name)}`).find(one => Object.hasOwn(PAGES, path + one)) ?? "";
  // The site stands in a line of its own.
  return { ...PAGES[path + tab], kind: `/${foldersOf(path).filter(folder => folder !== "[site]").map(folder => (open(folder) ? "…" : folder)).join("/")}${tab}` };
}

/** What somebody is asked for when they want help, so that they do not have to look for it. */
export interface Asking { page?: Here; version: string; site?: { id: string; name: string }; workspaces?: { id: string; name: string }[] }
/** What goes along: where it happened, and nothing of what stands there. */
export const linesOf = ({ page, version, site, workspaces = [] }: Asking): string[] => [
  ...workspaces.map(({ id, name }) => `Workspace: ${name} (${id})`), ...(site ? [`Site: ${site.name} (${site.id})`] : []), ...(page ? [`Page: ${page.name} (${page.kind})`] : []), `Version: ${version}`,
];
const about = ({ site, page }: Asking) => `Help${site ? ` with ${site.name}` : ""}${page ? `: ${page.name}` : ""}`;
/** A mail to whoever runs the service, with room above the lines for what somebody wants to say. */
export const mailTo = (support: string, asking: Asking) => `mailto:${support}?subject=${encodeURIComponent(about(asking))}&body=${encodeURIComponent(`\r\n\r\n\r\n${linesOf(asking).join("\r\n")}\r\n`)}`;
/** Everybody can read an issue, so it names neither a site nor a workspace. */
export const issueAt = (repository: string, { page, version }: Asking) => `${repository}/issues/new?title=${encodeURIComponent(page ? `${page.name}: ` : "")}&body=${encodeURIComponent(`\n\n\n${linesOf({ page, version }).join("\n")}\n`)}`;
