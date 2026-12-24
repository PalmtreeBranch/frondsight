import { one } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import { fileProblem, monthsIn, openPlaces, partIn, placeHeaders, placesFolder, placesSetting, settingsProblem } from "./file.ts";

export interface Credit { text: string; href: string }
/** What a file wants to have said beside its results. The type stands in the file. Whoever brings the file of somebody else looks into its licence. */
export const creditOf = (type: string): Credit | null =>
  /^DBIP/i.test(type) ? { text: "IP Geolocation by DB-IP", href: "https://db-ip.com" }
    : /^GeoLite2/i.test(type) ? { text: "This product includes GeoLite Data created by MaxMind, available from https://www.maxmind.com.", href: "https://www.maxmind.com" } : null;

const chore = () => kept("", "places", 60, async () => (await one<{ state: { used?: string[] }; error: string | null }>("select state, error from frondsight.chores where id = 'places' and site_id is null")) ?? null);

/**
 * The credit for wherever regions or cities are shown: below the list, on shared pages, in mails and files, in answers of the
 * API. The licence ends without it. Usually one, none when no file was ever used, and still one after PLACES was switched off,
 * because the visits from before keep their places. The link goes on the text, as it is.
 */
export async function placesCredit(): Promise<Credit[]> {
  const used = (await chore().catch(() => null))?.state?.used, types = [openPlaces()?.type, ...(Array.isArray(used) ? used : [])];
  return [...new Map(types.flatMap(type => (typeof type === "string" ? creditOf(type) ?? [] : [])).map(credit => [credit.href, credit])).values()];
}

/** The same as text, for answers of the API and for headers of files. Nothing when there is nobody to name. */
export async function placesNamed(): Promise<{ places_from?: string[] }> { const credits = await placesCredit(); return credits.length ? { places_from: credits.map(({ text, href }) => `${text} (${href})`) } : {}; }

/** The same for a page that offers regions and cities, and null on an install that knows none and never did. */
export async function placesShown(): Promise<Credit[] | null> { const credits = await placesCredit(); return credits.length || openPlaces() || placeHeaders() ? credits : null; }

const NETWORKS = { vercel: "Vercel", cloudflare: "Cloudflare", cloudfront: "CloudFront", bunny: "bunny.net" }, DAY = 86_400_000;
const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
/**
 * For Settings, "Places: DB-IP City Lite, December 2026", and what is wrong, with what to do about it. For whoever runs the
 * server, not for customers of a hosted one: it can name a path.
 */
export async function placesStatus(now = new Date()): Promise<{ text: string; problem: string | null }> {
  const setting = placesSetting(), db = openPlaces(), folder = placesFolder(), network = placeHeaders(), part = setting === "dbip" && folder ? partIn(folder) : null;
  const source = db ? `${/^DBIP-City-Lite/i.test(db.type) ? "DB-IP City Lite" : db.type}, ${month.format(db.built)}` : part ? `fetching, ${Math.floor(part.size / 1e6)} of ${Math.ceil(part.total / 1e6)} MB` : setting === "dbip" ? "fetching, 60 MB" : null;
  const text = [network ? `from the headers of ${NETWORKS[network]}` : null, source].filter(Boolean).join(", then ") || "only the country";
  const failed = setting === "dbip" ? (await chore().catch(() => null))?.error ?? null : null, days = db ? Math.floor((now.getTime() - db.built.getTime()) / DAY) : 0;
  const old = days > 70 ? `The file of places is ${days} days old, so more and more places are wrong. ${failed ?? (setting === "dbip" ? "" : "Put a new one in its place.")}`.trim() : null;
  return { text, problem: settingsProblem() ?? (setting ? fileProblem() : null) ?? old ?? (setting === "dbip" && folder && !monthsIn(folder).length ? failed : null) };
}
