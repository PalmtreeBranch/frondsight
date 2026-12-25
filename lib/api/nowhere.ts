import { everyChange, everyReport } from "../reports/all.ts";
import { meant, quoted } from "../reports/wrong.ts";
import { ROWS } from "../workspace/rows.ts";
import { json, open } from "./http.ts";

/** Every address under /api/v1. A test holds this list against the routes that there are. */
export const ADDRESSES = ["changes", "changes/{name}", "crawls", "erase", "events", "export/conversions", "export/{table}", "identify", "leads", "notes", "openapi.json", "payments", "reports", "reports/{name}", "sites", "spend", "subscriptions"].map(one => `/api/v1/${one}`);
/** What somebody may have meant with one word of an address, and where it is: get_live without /reports before it, or visits without /export. */
const places = (): Map<string, string> => new Map([
  ...["conversions", ...Object.keys(ROWS)].map(name => [name, `/api/v1/export/${name}`] as const), ...everyReport().map(({ name }) => [name, `/api/v1/reports/${name}`] as const), ...everyChange().map(({ name }) => [name, `/api/v1/changes/${name}`] as const),
  ...ADDRESSES.filter(one => !one.includes("{")).map(one => [one.slice("/api/v1/".length), one] as const),
]);

/** The answer at an address that does not exist, for a program and not for a person. It asks for no key, since it says nothing that the reference does not say to everybody. */
export function nowhere(request: Request): Response {
  // Anybody can ask here, so only the last words are compared, however long the address is.
  const { pathname } = new URL(request.url), words = pathname.slice("/api/v1/".length).split("/").filter(Boolean).slice(-3).reverse(), known = places(), names = [...known.keys()];
  const word = words.find(one => known.has(one)) ?? words.map(one => meant(one, names)).find(Boolean), place = word && known.get(word);
  return open(json({ error: `There is nothing at ${quoted(pathname)}.${place && place !== pathname ? ` Did you mean ${JSON.stringify(place)}?` : ""}`, code: "not_found", known: ADDRESSES }, 404));
}
