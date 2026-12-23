import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

/** A made-up Meta that answers the way its pages and the real error for a wrong token say. Nobody has held it against a real ad account. */
export interface Ran { day: string; id: string; name: string; spend: string; shown?: number; clicks?: number; /** Only an answer that asks for deleted campaigns has it. */ deleted?: true; /** No answer has it any more. The account still counts it. */ gone?: true }
export interface FakeAccount { name: string; currency: string; zone: string; ran: Ran[] }
export interface Asked { version: number; method: string; path: string; params: URLSearchParams; headers: IncomingHttpHeaders }
export interface Said { status?: number; body: string | object; headers?: Record<string, string>; /** Milliseconds before the first byte. */ after?: number }
export interface FakeMeta {
  port: number; /** Every token that holds, with the accounts it can see. */ tokens: Map<string, string[]>; accounts: Map<string, FakeAccount>;
  asked: Asked[]; /** Versions that are over. */ ended: Set<number>;
  /** Answers in place of the right ones. The first that gives one counts. */ instead: ((asked: Asked) => Said | undefined)[];
  /** The most rows on a page. */ most: number; /** With more rows than this, the answer is that it is too much at once. */ tooMany: number;
  reports: Map<string, { rows: object[]; /** How often it is not ready yet. */ rounds: number; status: string }>; rounds: number; status: string;
  close(): Promise<void>;
}
export const wrong = (code: number, sub?: number, message = "Something is wrong"): Said => ({ status: code === 190 ? 401 : 400, body: { error: { message, type: "OAuthException", code, ...(sub ? { error_subcode: sub } : {}), fbtrace_id: "AgxWDTOIZYg-07ST3QFeYUr" } } });

const FIELDS = new Set(["account_id", "account_currency", "campaign_id", "campaign_name", "spend", "impressions", "inline_link_clicks", "clicks", "account_name", "reach"]), cursor = (n: number) => `${Buffer.from(String(n)).toString("base64").replace(/=+$/, "")}ZD`;
export async function fakeMeta(): Promise<FakeMeta> {
  const meta: FakeMeta = { port: 0, tokens: new Map(), accounts: new Map(), asked: [], ended: new Set(), instead: [], most: 500, tooMany: Infinity, reports: new Map(), rounds: 0, status: "Job Completed", close: () => new Promise(done => { server.closeAllConnections(); server.close(() => done()); }) };
  let made = 6_023_920_149_050;
  const page = (all: object[], { version, path, params, headers }: Asked): Said => {
    const size = Math.min(Number(params.get("limit") ?? 25), meta.most), after = params.get("after"), at = after ? Array.from({ length: Math.ceil(all.length / size) + 1 }, (_, i) => i * size).findIndex(n => cursor(n) === after) * size : 0;
    if (at < 0) return wrong(100, 0, "Invalid cursors values");
    const rows = all.slice(at, at + size), next = new URL(`https://graph.facebook.com/v${version}.0/${path}?${params}`);
    next.searchParams.set("after", cursor(at + size)); next.searchParams.set("access_token", (headers.authorization ?? "").replace(/^Bearer /, ""));
    return { body: { data: rows, ...(all.length ? { paging: { cursors: { before: cursor(at), after: cursor(at + size) }, ...(at + size < all.length ? { next: next.href } : {}) } } : {}) } };
  };
  const rowsOf = (id: string, params: URLSearchParams): object[] | Said => {
    const account = meta.accounts.get(id)!, { since, until } = JSON.parse(params.get("time_range") ?? "{}"), fields = (params.get("fields") ?? "").split(","), statuses = params.get("filtering") ?? "";
    if (!since || since > until || params.get("time_increment") !== "1") return wrong(100, 0, "Invalid parameter");
    const unknown = fields.find(field => !FIELDS.has(field));
    if (unknown) return wrong(100, 0, `(#100) ${unknown} is not valid for fields param.`);
    const ran = account.ran.filter(({ day }) => day >= since && day <= until), pick = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([key]) => fields.includes(key) || key.startsWith("date_"))), facts = { account_id: id, account_currency: account.currency };
    if (params.get("level") === "account") return [...Map.groupBy(ran, ({ day }) => day)].sort().map(([day, all]) => pick({ ...facts, spend: String(Math.round(all.reduce((sum, { spend }) => sum + Number(spend), 0) * 100) / 100), date_start: day, date_stop: day }));
    return ran.filter(({ gone, deleted }) => !gone && (!deleted || statuses.includes("DELETED"))).sort((a, b) => a.day.localeCompare(b.day)).map(row => pick({ ...facts, campaign_id: row.id, campaign_name: row.name, spend: row.spend, impressions: String(row.shown ?? 0), ...(row.clicks === undefined ? {} : { inline_link_clicks: String(row.clicks) }), date_start: row.day, date_stop: row.day }));
  };
  const answer = (asked: Asked): Said => {
    const { version, method, path, params, headers } = asked, token = (headers.authorization ?? "").replace(/^Bearer /, "");
    for (const other of meta.instead) { const said = other(asked); if (said) return said; }
    if (meta.ended.has(version)) return wrong(2635, 0, `(#2635) You are calling a deprecated version of the Ads API. Please update to the latest version: v${version + 1}.0.`);
    const sees = meta.tokens.get(token);
    if (!sees || params.has("access_token")) return wrong(190, 0, "Invalid OAuth access token - Cannot parse access token");
    if (path === "me/adaccounts") return page(sees.map(id => ({ id: `act_${id}`, account_id: id, name: meta.accounts.get(id)!.name, currency: meta.accounts.get(id)!.currency, timezone_name: meta.accounts.get(id)!.zone })), asked);
    const [first, second] = path.split("/"), report = meta.reports.get(first), id = first.replace(/^act_/, "");
    if (report && !second) { const done = report.rounds-- <= 0; return { body: { id: first, account_id: "1", async_status: done ? report.status : "Job Running", async_percent_completion: done ? 100 : 40 } }; }
    if (report) return page(report.rows, asked);
    if (!sees.includes(id) || second !== "insights") return wrong(100, 33, `Unsupported get request. Object with ID '${first}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`);
    const rows = rowsOf(id, params);
    if (!Array.isArray(rows)) return rows;
    if (method === "POST") { const id = String(made++); meta.reports.set(id, { rows, rounds: meta.rounds, status: meta.status }); return { body: `{\n  "report_run_id": ${id}\n}` }; }
    return rows.length > meta.tooMany ? wrong(100, 1487534, "Please reduce the amount of data you're asking for, then retry your request") : page(rows, asked);
  };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", part => { body += part; }).on("end", () => {
      const url = new URL(request.url!, "http://x"), [, version, path] = /^\/v(\d+)\.0\/(.+)$/.exec(url.pathname) ?? [], asked: Asked = { version: Number(version), method: request.method!, path: path ?? "", params: request.method === "POST" ? new URLSearchParams(body) : url.searchParams, headers: request.headers };
      meta.asked.push(asked);
      const said = answer(asked), text = typeof said.body === "string" ? said.body : JSON.stringify(said.body);
      setTimeout(() => { response.writeHead(said.status ?? 200, { "content-type": text.startsWith("<") ? "text/html" : "application/json; charset=UTF-8", ...said.headers }); response.end(text); }, said.after ?? 0);
    });
  });
  await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
  meta.port = (server.address() as AddressInfo).port;
  return meta;
}
