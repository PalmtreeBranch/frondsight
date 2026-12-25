/**
 * What somebody may do, in words. People have these through their role in a workspace. A key or a connected app names the ones
 * it has, and never gets more than whoever made it may do at that very moment.
 */
export const RIGHTS = {
  read: { label: "Read sums", hint: "Visitors, sources, pages, events, funnels, notes and bots, as sums." },
  visits: { label: "Read single visits", hint: "Visits one by one, with their pages and events, and who is here now." },
  money: { label: "Read customers and money", hint: "Accounts, leads, plans, payments and revenue." },
  notes: { label: "Write notes", hint: "Notes on the chart, such as a release." },
  manage: { label: "Change settings", hint: "Names and settings of a site, funnels, segments, names of events, and alerts to people of the workspace." },
  share: { label: "Share and connect", hint: "Links, widgets, web addresses for messages, connections and names of your own: everything that sends numbers out or lets something in." },
  send: { label: "Send events", hint: "Events, leads, who is who, payments and subscriptions." },
  bots: { label: "Send visits of bots", hint: "Which bots came to a site, and nothing else." },
  spend: { label: "Send ad costs", hint: "What campaigns cost, day by day." },
  export: { label: "Take raw rows", hint: "Visits, payments, accounts and leads, one row for each." },
  erase: { label: "Erase one person", hint: "One account or one user, with everything about them." },
  remove: { label: "Take out what was counted", hint: "Visits, events and payments that should not count, for good." },
  delete: { label: "Delete sites", hint: "Whole sites, with everything in them." },
  people: { label: "Manage people", hint: "Invite and remove viewers and editors." },
  keys: { label: "Manage keys", hint: "Make and renew keys of its own that open no more than this one, and end any such key." },
  plan: { label: "Plan and data", hint: "The bill, how long data is kept, and closing the workspace." },
} as const;
export type Right = keyof typeof RIGHTS;
export const isRight = (value: unknown): value is Right => typeof value === "string" && Object.hasOwn(RIGHTS, value);

const VIEWER: Right[] = ["read", "visits", "money"], EDITOR: Right[] = [...VIEWER, "notes", "manage", "share", "send", "bots", "spend"];
export const ROLES = {
  viewer: { label: "Viewer", hint: "Sees every report and changes nothing.", rights: VIEWER },
  editor: { label: "Editor", hint: "Runs sites: funnels, alerts, notes, goals, links and connections. No people, no bill, and no deleting a site or what was counted there.", rights: EDITOR },
  admin: { label: "Admin", hint: "Does everything, with people, keys, the bill and the data.", rights: Object.keys(RIGHTS) as Right[] },
} as const satisfies Record<string, { label: string; hint: string; rights: readonly Right[] }>;
export type Role = keyof typeof ROLES;
/** What somebody reads who chooses a role. An install of one's own has no bill. */
export const hintOf = (role: Role, service: boolean): string => (service ? ROLES[role].hint : ROLES[role].hint.replace(" no bill,", "").replace(", the bill", ""));
export const isRole = (value: unknown): value is Role => typeof value === "string" && Object.hasOwn(ROLES, value);
/** The one place that says what a role is good for. Nothing else compares a role with a word. */
export const can = (role: Role, right: Right): boolean => (ROLES[role].rights as readonly Right[]).includes(right);
/** The lowest role that may do this, for a page that has to say whom to ask. */
export const needs = (right: Right): Role => (Object.keys(ROLES) as Role[]).find(role => can(role, right))!;
/** Everybody who may do this, for a question to the database. */
export const rolesWith = (right: Right): Role[] => (Object.keys(ROLES) as Role[]).filter(role => can(role, right));
/** What somebody reads who may not do this. Whom to ask comes after it. */
export const onlyFor = (right: Right): string => (needs(right) === "editor" ? "Only an editor or an admin can do this." : "Only an admin can do this.");
/** What a key or an app may do now: the rights it names, as far as whoever made it still has them. */
export const within = (rights: readonly Right[], role: Role): Right[] => rights.filter(right => can(role, right));

/**
 * What a connected app can ask for. An assistant reads names and paths that any visitor can make up, and such a text could tell
 * it to send the numbers away. So nothing that sends out, lets in or destroys is ever in its reach.
 */
export const APP_RIGHTS: readonly Right[] = ["read", "visits", "money", "notes", "spend", "manage"];
/** Rights that go together, for whoever makes a key and does not want to think about each one. */
export const KEY_SETS = {
  read: { label: "Read", hint: "For a dashboard or a script that asks for reports.", rights: ["read", "visits", "money"] },
  server: { label: "Server", hint: "For your own server: events, leads, costs, notes, and erasing a person.", rights: ["send", "bots", "spend", "notes", "erase"] },
  plugin: { label: "Plugin", hint: "For a plugin or a service of somebody else, which cannot keep a key as safe as you can.", rights: ["send", "bots"] },
  spend: { label: "Costs only", hint: "For a script inside an ad account.", rights: ["spend"] },
  notes: { label: "Notes only", hint: "For a build that writes down a release.", rights: ["notes"] },
  bots: { label: "Bots only", hint: "For the server or the network in front of your site.", rights: ["bots"] },
  everything: { label: "Everything", hint: "All that can be done with a key. Keep it as you keep a password.", rights: (Object.keys(RIGHTS) as Right[]).filter(right => right !== "plan") },
} as const satisfies Record<string, { label: string; hint: string; rights: readonly Right[] }>;
/** What a key of a site may do that names no rights: all that its kind can. */
export const OLD_KEYS: Record<"read" | "write", readonly Right[]> = { read: ["read", "visits", "money"], write: ["send", "bots", "spend", "notes", "erase"] };
/** Rights that nothing outside the app asks for yet. They are not offered for a key, because a tick that does nothing is a promise. Whoever builds the way takes the right out of here. */
export const NO_WAY_YET: readonly Right[] = ["people"];
/** What somebody can tick for a key today. None has the right to the bill and to closing the workspace. */
export const forKeys = (rights: readonly Right[]): Right[] => rights.filter(right => right !== "plan" && !NO_WAY_YET.includes(right));
/** Rights over the workspace. For a key that opens some sites these would reach further than its list. */
export const FOR_ALL: readonly Right[] = ["people", "keys"];
const WITH: Partial<Record<Right, readonly Right[]>> = { visits: ["read"], money: ["read"], share: ["read", "money"], export: ["read", "visits", "money"] };
/** These rights, with those that they are nothing without. */
export const withOthers = (rights: readonly Right[]): Right[] => (Object.keys(RIGHTS) as Right[]).filter(right => rights.includes(right) || rights.some(one => WITH[one]?.includes(right)));
/** The ready set that these rights are. */
export const setOf = (rights: readonly Right[]): keyof typeof KEY_SETS | undefined => (Object.keys(KEY_SETS) as (keyof typeof KEY_SETS)[]).find(key => { const own = forKeys(KEY_SETS[key].rights); return own.length === rights.length && own.every(right => rights.includes(right)); });
/** What the rights of a key are called together: the name of a ready set, the one right, or how many there are. */
export const calledRights = (rights: readonly Right[]): string => { const set = setOf(rights); return set ? KEY_SETS[set].label : rights.length === 1 ? RIGHTS[rights[0]].label : `${rights.length} rights`; };
