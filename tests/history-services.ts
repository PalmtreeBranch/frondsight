import { createPublicKey, verify, type JsonWebKeyInput } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { Outside } from "../lib/core/outside.ts";

/** Made-up services in place of DataFast and Google, on this machine. They work out every answer from a list of made-up visits, in the form of the documents of both, and a test works out the same sums by itself. */
export interface Asked { host: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: any }
export interface Said { status?: number; headers?: Record<string, string>; body?: unknown; /** Milliseconds to think. */ after?: number; /** Breaks off instead of an answer. */ cut?: true }
const holder = globalThis as unknown as { __frondsightOutside?: Outside };

/** Lets every call of FrondSight end at `say`. `close` puts everything back. */
export async function world(say: (asked: Asked) => Said): Promise<{ asked: Asked[]; port: number; close(): Promise<void> }> {
  const asked: Asked[] = [], server = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const url = new URL(request.url!, "http://made.up"), [, host, ...path] = url.pathname.split("/"), json = String(request.headers["content-type"]).includes("json");
    const one: Asked = { host, path: `/${path.join("/")}`, query: url.searchParams, headers: request.headers, body: json ? JSON.parse(text) : text };
    asked.push(one);
    const { status = 200, headers = {}, body = "", after = 0, cut } = say(one);
    if (after) await new Promise(done => setTimeout(done, after));
    if (cut) return void request.socket.destroy();
    response.writeHead(status, { "content-type": typeof body === "string" ? "text/html" : "application/json", ...headers }).end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  holder.__frondsightOutside = { instead: url => `http://127.0.0.1:${port}/${url.hostname}`, wait: async () => {} };
  return { asked, port, close: () => { delete holder.__frondsightOutside; server.closeAllConnections(); return new Promise(done => server.close(() => done())); } };
}

export type Page = [host: string, path: string];
export interface Visit { day: string; who: string; device: string; browser: string; os: string; country: string; /** As DataFast calls it. */ referrer: string; tags: Record<string, string>; pages: Page[]; goals: string[]; seconds: number }
/** Always the same numbers, so that a test that fails can be looked at. */
function chance(seed: number) { let at = seed; return (n: number) => { at = (at * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((at / 2_147_483_648) * n); }; }
export const dayAfter = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const TAGGED: Record<string, string>[] = [{}, {}, {}, { utm_source: "google", utm_medium: "cpc", utm_campaign: "launch" }, { utm_source: "google", utm_medium: "cpc", utm_campaign: "launch", utm_term: "saddle" }, { utm_source: "google", utm_medium: "cpc" }, { ref: "partner" }, { utm_source: "newsletter", utm_medium: "email" }];
/** So many days with some visits each. Whoever comes back does so with another browser, from somewhere else and on another day. */
export function visitsFor(first: string, days: number, eachDay = 8, seed = 7): Visit[] {
  const next = chance(seed), pick = <T>(list: T[]) => list[next(list.length)];
  return Array.from({ length: days }, (_, i) => Array.from({ length: 1 + next(eachDay * 2) }, (): Visit => {
    const device = pick(["desktop", "desktop", "mobile", "tablet"]), pages: Page[] = Array.from({ length: 1 + next(4) }, () => pick<Page>([["example.com", "/"], ["example.com", "/pricing"], ["example.com", "/blog/saddles"], ["app.example.com", "/"], ["app.example.com", "/start"]]));
    return {
      day: dayAfter(first, i), who: `p${next(60)}`, device, browser: device === "desktop" ? pick(["Chrome", "Firefox", "Safari"]) : pick(["Mobile Safari", "Chrome"]), os: device === "desktop" ? pick(["Mac OS", "Windows"]) : pick(["iOS", "Android"]),
      country: pick(["United States", "Sweden", "South Korea", "Germany"]), referrer: pick(["Direct / None", "Google", "Hacker News", "news.example.org"]), tags: pick(TAGGED), pages, goals: next(4) ? [] : Array.from({ length: 1 + next(2) }, () => pick(["signup", "checkout started"])), seconds: next(400),
    };
  })).flat();
}

const people = (visits: Visit[]) => new Set(visits.map(({ who }) => who)).size, group = <T>(visits: Visit[], by: (visit: Visit) => T[]) => { const out = new Map<string, { value: T; visits: Visit[] }>(); for (const visit of visits) for (const [key, value] of new Map(by(visit).map(value => [JSON.stringify(value), value]))) { if (!out.has(key)) out.set(key, { value, visits: [] }); out.get(key)!.visits.push(visit); } return [...out.values()]; };
export interface Sums { visitors: number; visits: number; pageviews: number; bounces: number; seconds: number }
const NONE: Sums = { visitors: 0, visits: 0, pageviews: 0, bounces: 0, seconds: 0 };
/** What FrondSight has to say about a value: people counted by day, and everything else added up. */
export function sumsBy(visits: Visit[], by: (visit: Visit) => string[]): Record<string, Sums> {
  const out: Record<string, Sums> = {};
  for (const day of new Set(visits.map(({ day }) => day))) for (const { value, visits: some } of group(visits.filter(visit => visit.day === day), by)) {
    const sum = (out[value] ??= { ...NONE });
    sum.visitors += people(some); sum.visits += some.length;
    for (const { pages, seconds } of some) { sum.pageviews += pages.length; sum.seconds += seconds; sum.bounces += pages.length === 1 ? 1 : 0; }
  }
  return out;
}

/** Somebody who has paid, as the list of visitors has them. `days` are the ones they were there on. */
export interface Buyer { id: string; days: string[]; first?: string | null; acquisition: Record<string, string | null> }
export interface DatafastWorld { visits: Visit[]; customers?: Buyer[]; key?: string; website?: string; domain?: string; timezone?: string; /** Questions a minute. */ limit?: number; /** Whoever fits a filter once is in it with all of their visits. */ byPerson?: boolean; /** Comes before every answer. */ first?: (asked: Asked) => Said | undefined; /** What else the account knows, for `/admin/`. A path that is not there is one that the key has no right for. */ admin?: Record<string, object | ((asked: Asked) => Said)> }
/** DataFast as its documents describe it. */
export function datafastWorld({ visits, key = "dft" + "_abcdefgh12345678", website = "665f0b3c4d2e1a0012345678", domain = "example.com", timezone = "America/New_York", limit = Infinity, byPerson = false, first, admin = {}, customers = [] }: DatafastWorld) {
  let left = limit, turn = 0, reset = Math.floor(Date.now() / 1_000) + 60;
  const failed = (status: number, message: string): Said => ({ status, body: { status: "error", error: { code: status, message } } });
  const FIELDS: Record<string, (visit: Visit) => string[]> = {
    device: visit => [visit.device], browser: visit => (visit.browser === "Mobile Safari" ? ["Mobile Safari", "Safari"] : [visit.browser]), os: visit => [visit.os], country: visit => [visit.country, { "United States": "US", Sweden: "SE", "South Korea": "KR", Germany: "DE" }[visit.country] ?? "-"], referrer: visit => [visit.referrer.replace("Direct / None", "Direct/None")],
    hostname: visit => visit.pages.map(([host]) => host), page: visit => visit.pages.map(([, path]) => path), entry_page: visit => [visit.pages[0][1]], goal: visit => visit.goals, ...Object.fromEntries(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref", "source", "via"].map(tag => [tag, (visit: Visit) => [visit.tags[tag] ?? ""]])),
  };
  const say = (asked: Asked): Said => {
    const { path, query, headers } = asked, early = first?.(asked);
    if (early) return early;
    if (headers.authorization !== `Bearer ${key}`) return failed(401, "Invalid token");
    if (Date.now() / 1_000 > reset) { left = limit; reset = Math.floor(Date.now() / 1_000) + 60; }
    if (left <= 0) return { status: 429, headers: { "x-ratelimit-limit": String(limit), "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }, body: { error: "Too many requests", message: "Rate limit exceeded...", limit, remaining: 0, reset } };
    left--;
    const rate: Record<string, string> = limit === Infinity ? {} : { "x-ratelimit-limit": String(limit), "x-ratelimit-remaining": String(left), "x-ratelimit-reset": String(reset) }, good = (body: object): Said => ({ headers: rate, body: { status: "success", ...body } });
    if (path.startsWith("/api/v1/admin/")) { const there = admin[path.slice("/api/v1/admin".length)]; return there === undefined ? failed(403, "Missing permission") : typeof there === "function" ? there(asked) : good(there); }
    if (key.startsWith("dft_") ? query.get("websiteId") !== website : query.has("websiteId")) return failed(404, "Website not found");
    const name = path.slice("/api/v1/analytics/".length), start = query.get("startAt"), end = query.get("endAt");
    if (name === "metadata") return good({ data: [{ domain, timezone, name: "Example", logo: null, kpiColorScheme: "orange", kpi: "signup", currency: "USD" }] });
    if (!start !== !end) return failed(400, "startAt and endAt must be provided together");
    if (path === "/api/v1/visitors") {
      const size = Number(query.get("limit") ?? 100), offset = Number(query.get("offset") ?? 0), there = customers.map(one => ({ ...one, last: one.days.filter(day => day >= start! && day <= end!).sort().at(-1) })).filter(({ last }) => last).sort((a, b) => (a.last! < b.last! ? 1 : a.last! > b.last! ? -1 : a.id < b.id ? -1 : 1));
      if (size > 250 || query.get("isCustomer") !== "true") return failed(400, "Unsupported query parameter");
      return good({ data: there.slice(offset, offset + size).map(({ id, last, days, first, acquisition }) => ({
        visitorId: id, lastSeenAt: `${last}T12:00:00Z`, visitorFirstSeenAt: first === undefined ? `${[...days].sort()[0]}T09:20:00Z` : first, visitorSessionNumber: days.length, visitorType: days.length > 1 ? "returning" : "new", currentUrl: "example.com/secret-page",
        identity: { country: "US", region: "CA", city: "San Francisco", browser: "Chrome", os: "Mac OS", device: "desktop" }, acquisition,
      })), pagination: { limit: size, offset, total: there.length, hasMore: offset + size < there.length } });
    }
    let some = visits.filter(({ day }) => !start || (day >= start && day <= end!));
    for (const [filter, text] of query) {
      if (!filter.startsWith("filter_")) continue;
      const of = FIELDS[filter.slice(7)], wanted = text.split(",");
      if (!of || (filter === "filter_device" && !["desktop", "mobile", "tablet"].includes(text))) return failed(400, `Invalid ${filter}`);
      const fits = some.filter(visit => of(visit).some(value => wanted.includes(value))), who = new Set(fits.map(({ who }) => who));
      some = byPerson ? some.filter(visit => who.has(visit.who)) : fits;
    }
    const size = Math.min(1_000, Number(query.get("limit") ?? 100)), offset = Number(query.get("offset") ?? 0), page = (rows: object[]) => good({ data: rows.slice(offset, offset + size), pagination: { limit: size, offset, total: rows.length } });
    if (name === "timeseries") {
      const interval = start === end && query.get("interval") === "day" ? "hour" : query.get("interval"), row = (timestamp: string, of: Visit[]) => ({ timestamp, visitors: people(of), pageviews: of.reduce((sum, { pages }) => sum + pages.length, 0), sessions: of.length, revenue: 0, payments: 0 });
      const names = interval === "month" ? [...new Set(visits.map(({ day }) => day.slice(0, 7)))].map(month => `${month}-01`) : Array.from({ length: (Date.parse(end!) - Date.parse(start!)) / 86_400_000 + 1 }, (_, i) => dayAfter(start!, i));
      if (interval === "hour") return page(Array.from({ length: 24 }, (_, hour) => row(`${start}T${String(hour).padStart(2, "0")}:00:00Z`, hour === 9 ? some : [])));
      return page(names.map(day => row(`${day}T00:00:00Z`, some.filter(visit => (interval === "month" ? visit.day.slice(0, 7) === day.slice(0, 7) : visit.day === day)))));
    }
    if (name === "overview") return good({ data: [{ visitors: people(some), pageviews: some.reduce((sum, { pages }) => sum + pages.length, 0), sessions: some.length, bounce_rate: some.length ? Math.round(some.filter(({ pages }) => pages.length === 1).length / some.length * 1_000) / 10 : 0, avg_session_duration: some.length ? Math.round(some.reduce((sum, { seconds }) => sum + seconds, 0) / some.length) : 0 }] });
    if (name === "goals") return page(group(some, ({ goals }) => goals).map(({ value, visits }) => ({ goal: value, completions: visits.reduce((sum, { goals }) => sum + goals.filter(goal => goal === value).length, 0), visitors: people(visits) })));
    const LISTS: Record<string, (visit: Visit) => object[]> = {
      devices: ({ device }) => [{ device }], browsers: ({ browser }) => [{ browser }], "operating-systems": ({ os }) => [{ operating_system: os }], countries: ({ country }) => [{ country, image: "" }], referrers: ({ referrer }) => [{ referrer }], hostnames: ({ pages }) => pages.map(([hostname]) => ({ hostname })),
      pages: ({ pages }) => pages.map(([hostname, path]) => ({ hostname, path })), campaigns: ({ tags }) => (Object.keys(tags).length ? [{ campaign: Object.fromEntries(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref", "source", "via"].map(tag => [tag, tags[tag] ?? ""])) }] : []),
    };
    if (!LISTS[name]) return failed(404, "Not found");
    // Equal ones stand now this way round and now the other, as nobody promises anything else.
    const way = turn++ % 2 ? 1 : -1;
    return page(group(some, LISTS[name]).map(({ value, visits }) => ({ ...value, visitors: people(visits), revenue: 0, payments: 0 })).sort((a, b) => b.visitors - a.visitors || (JSON.stringify(a) < JSON.stringify(b) ? way : -way)));
  };
  return { say, key, website };
}

/** The public test key of RFC 7515, A.2, in two pieces, because whoever looks for lost keys would find it here. Never use it for anything real. */
export const RFC_KEY: JsonWebKeyInput["key"] = {
  kty: "RSA", e: "AQAB", n: "ofgWCuLjybRlzo0tZWJjNiuSfb4p4fAkd_wWJcyQoTbji9k0l8W26mPddxHmfHQp-Vaw-4qPCJrcS2mJPMEzP1Pt0Bm4d4QlL-yRT-SFd2lZS-pCgNMsD1W_YpRPEwOWvG6b32690r2jZ47soMZo9wGzjb_7OMg0LOL-bSf63kpaSHSXndS5z5rexMdbBYUsLA9e-KXBdQOS-UTo7WTBEMa2R2CapHg665xsmtdVMTBQY4uDZlxvb3qCo5ZwKh9kG4LT6_I5IhlJH7aGhyxXFvUK-DWNmoudF8NAco9_h9iaGNj8q2ethFkMLs91kzk2PAcDTW9gb54h4FRWyuXpoQ",
  d: "Eq5xpGnNCivDflJsRQBXHx1hdR1k6Ulwe2JZD50LpXyWPEAeP88vLNO97IjlA7_GQ5sLKMgvfTeXZx9SE-7YwVol2NXOoAJe46sui395IW_GO-pWJ1O0BkTGoVEn2bKVRUCgu-GjBVaYLU6f3l9kJfFNS3E0QbVdxzubSu3Mkqzjkn439X0M_V51gfpRLI9JYanrC4D4qAdGcopV_0ZHHzQlBjudU2QvXt4ehNYTCBr6XCLQUShb1juUO1ZdiYoFaFQT5Tw8bGUl_x_" + "jTj3ccPDVZFD9pIuhLhBOneufuBiB4cS98l2SR_RQyGWSeWjnczT0QU91p1DhOVRuOopznQ",
  p: "4BzEEOtIpmVdVEZNCqS7baC4crd0pqnRH_5IB3jw3bcxGn6QLvnEtfdUdiYrqBdss1l58BQ3KhooKeQTa9AB0Hw_Py5PJdTJNPY8cQn7ouZ2KKDcmnPGBY5t7yLc1QlQ5xHdwW1VhvKn-nXqhJTBgIPgtldC-KDV5z-y2XDwGUc", q: "uQPEfgmVtjL0Uyyx88GZFF1fOunH3-7cepKmtH4pxhtCoHqpWmT8YAmZxaewHgHAjLYsp1ZSe7zFYHj7C6ul7TjeLQeZD_YwD66t62wDmpe_HlB-TnBA-njbglfIsRLtXlnDzQkv5dTltRJ11BKBBypeeF6689rjcJIDEz9RWdc",
  dp: "BwKfV3Akq5_MFZDFZCnW-wzl-CCo83WoZvnLQwCTeDv8uzluRSnm71I3QCLdhrqE2e9YkxvuxdBfpT_PI7Yz-FOKnu1R6HsJeDCjn12Sk3vmAktV2zb34MCdy7cpdTh_YVr7tss2u6vneTwrA86rZtu5Mbr1C1XsmvkxHQAdYo0", dq: "h_96-mK1R_7glhsum81dZxjTnYynPbZpHziZjeeHcXYsXaaMwkOlODsWa7I9xXDoRwbKgB719rrmI2oKr6N3Do9U0ajaHF-NKJnwgjMd2w9cjz3_-kyNlxAr2v4IKhGNpmM5iIgOS1VZnOZ68m6_pbLBSp3nssTdlqvd0tIiTHU",
  qi: "IYd7DHOhrWvxkwPQsRM2tOgrjbcrfvtQJipd-DlcxyVuuM9sQLdgjVk2oy26F0EmpScGLq2MowX7fhd_QJQ3ydy5cY7YIBi87w93IKLEdfnbJtoOPLUW0ITrJReOgo1cq9SbsxYawBgfp_gh6A5603k2-ZQwVK0JKSHuLFkuQ3U",
};

export interface GoogleWorld { visits: Visit[]; property?: string; timeZone?: string; email?: string; /** What Google adds to an answer. */ metadata?: object; first?: (asked: Asked) => Said | undefined }
/** Google as its documents describe it: a token for a signed letter, and reports of some dimensions and metrics. */
export function googleWorld({ visits, property = "123456789", timeZone = "Europe/Stockholm", email = "frondsight@example-project.iam.gserviceaccount.com", metadata = {}, first }: GoogleWorld) {
  const tokens = new Set<string>(), failed = (status: number, message: string, more: object = {}): Said => ({ status, body: { error: { code: status, message, ...more } } });
  const source = ({ referrer, tags }: Visit) => (tags.utm_source ? [tags.utm_source, tags.utm_medium ?? "(not set)", tags.utm_campaign ?? "(not set)", "(not set)", tags.utm_term ?? "(not set)"] : referrer === "Direct / None" ? ["(direct)", "(none)", "(direct)", "(not set)", "(not set)"] : referrer === "Google" ? ["google", "organic", "(organic)", "(not set)", "(not provided)"] : [referrer === "Hacker News" ? "news.ycombinator.com" : referrer, "referral", "(referral)", "(not set)", "(not set)"]);
  const of = (visit: Visit, name: string, page: Page, event: string): string => ({
    date: visit.day.replaceAll("-", ""), countryId: { "United States": "US", Sweden: "SE", "South Korea": "KR", Germany: "DE" }[visit.country]!, deviceCategory: visit.device, browser: visit.browser === "Mobile Safari" ? "Safari" : visit.browser, operatingSystem: visit.os === "Mac OS" ? "Macintosh" : visit.os,
    sessionSource: source(visit)[0], sessionMedium: source(visit)[1], sessionCampaignName: source(visit)[2], sessionManualAdContent: source(visit)[3], sessionGoogleAdsKeyword: source(visit)[4], landingPage: visit.pages[0][1], pagePath: page[1], hostName: page[0], eventName: event,
  } as Record<string, string>)[name];
  const report = ({ dateRanges: [{ startDate, endDate }], dimensions, metrics, limit = 10_000, offset = 0, orderBys, dimensionFilter }: any) => {
    const names: string[] = dimensions.map(({ name }: any) => name), rows = new Map<string, { values: string[]; visits: Set<Visit>; views: number }>(), out: string[] = dimensionFilter?.notExpression.filter.inListFilter.values ?? [];
    for (const visit of visits) {
      if (visit.day < startDate || visit.day > endDate) continue;
      const parts: [Page, string][] = names.includes("eventName") ? [...visit.pages.map((): [Page, string] => [visit.pages[0], "page_view"]), [visit.pages[0], "session_start"], ...visit.goals.map((goal): [Page, string] => [visit.pages[0], goal])] : visit.pages.map(page => [page, ""]);
      for (const [page, event] of parts) {
        if (out.includes(event)) continue;
        const values = names.map(name => of(visit, name, page, event)), key = JSON.stringify(values), row = rows.get(key) ?? rows.set(key, { values, visits: new Set(), views: 0 }).get(key)!;
        row.visits.add(visit); row.views++;
      }
    }
    const all = [...rows.values()].sort((a, b) => { for (const { dimension, desc } of orderBys) { const i = names.indexOf(dimension.dimensionName), sign = desc ? -1 : 1; if (a.values[i] !== b.values[i]) return a.values[i] < b.values[i] ? -sign : sign; } return 0; });
    const metric = ({ visits, views }: { visits: Set<Visit>; views: number }, { name, expression }: any): string => {
      const some = [...visits];
      if (name === "bounces" && expression !== "sessions - engagedSessions") throw new Error(`Unknown expression ${expression}`);
      return String({ totalUsers: people(some), sessions: some.length, screenPageViews: views, eventCount: views, bounces: some.filter(({ pages }) => pages.length === 1).length, averageSessionDuration: some.reduce((sum, { seconds }) => sum + seconds, 0) / some.length }[name as string]);
    };
    const page = all.slice(offset, offset + limit).map(row => ({ dimensionValues: row.values.map(value => ({ value })), metricValues: metrics.map((one: any) => ({ value: metric(row, one) })) }));
    // Without a row there is no list either.
    return { dimensionHeaders: dimensions, metricHeaders: metrics.map(({ name }: any) => ({ name, type: "TYPE_INTEGER" })), ...(page.length ? { rows: page } : {}), rowCount: all.length, metadata: { currencyCode: "SEK", timeZone, ...metadata }, kind: "analyticsData#runReport" };
  };
  const say = (asked: Asked): Said => {
    const early = first?.(asked);
    if (early) return early;
    if (asked.host === "oauth2.googleapis.com") {
      const form = new URLSearchParams(asked.body), [head, claims, signature] = form.get("assertion")!.split("."), { iss, aud, scope, iat, exp } = JSON.parse(Buffer.from(claims, "base64url").toString());
      const right = form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" && aud === "https://oauth2.googleapis.com/token" && scope === "https://www.googleapis.com/auth/analytics.readonly" && exp - iat <= 3_600 && iss === email && verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), createPublicKey({ key: { kty: "RSA", e: RFC_KEY.e, n: RFC_KEY.n }, format: "jwk" }), Buffer.from(signature, "base64url"));
      if (!right) return { status: 400, body: { error: "invalid_grant", error_description: "Invalid JWT Signature." } };
      const token = `ya29.made-up-${tokens.size}`;
      tokens.add(token);
      return { body: { access_token: token, expires_in: 3_599, token_type: "Bearer" } };
    }
    if (!tokens.has(String(asked.headers.authorization).replace("Bearer ", ""))) return failed(401, "Request had invalid authentication credentials.", { status: "UNAUTHENTICATED" });
    if (asked.host === "analyticsadmin.googleapis.com") return asked.query.get("pageToken") ? { body: { accountSummaries: [{ displayName: "Acme", propertySummaries: [{ property: `properties/${property}`, displayName: "Acme shop" }] }] } } : { body: { accountSummaries: [{ displayName: "Acme" }, { displayName: "Other", propertySummaries: [{ property: "properties/5", displayName: "Old" }] }], nextPageToken: "more" } };
    if (asked.path !== `/v1beta/properties/${property}:batchRunReports`) return failed(403, "User does not have sufficient permissions for this property.", { status: "PERMISSION_DENIED" });
    return asked.body.requests.length > 5 ? failed(400, "Too many requests in a batch.") : { body: { reports: asked.body.requests.map(report), kind: "analyticsData#batchRunReports" } };
  };
  return { say, tokens };
}
