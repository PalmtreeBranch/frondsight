import { Ended, Stop } from "./stop.ts";
import { clean } from "./text.ts";
import { alone, connection, keep, type Connection } from "./keep.ts";
import type { Command } from "./commands.ts";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
/** The address as it was typed, without what stands behind the host. A token travels to it, so it has to be https, or this computer. */
export function addressOf(typed: string): string {
  const text = typed.trim(), whole = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `${/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text) ? "http" : "https"}://${text}`;
  let url: URL; try { url = new URL(whole); } catch { throw new Stop(2, `${JSON.stringify(clean(typed))} is no address. Write it as in https://analytics.example.com.`); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.includes(url.hostname))) throw new Stop(2, `Only https, or http to this computer. ${clean(url.origin)} would send your key where others can read it.`);
  if (url.username || url.password) throw new Stop(2, "Leave out the name and the password in the address.");
  return url.origin;
}
/** An address that the server named, before anything is sent there or opened. It has to be on the host that was typed. */
export function named(value: unknown, address: string): string {
  let url: URL | undefined; try { url = new URL(String(value)); } catch { /* Said below. */ }
  if (!url || url.host !== new URL(address).host || url.protocol !== new URL(address).protocol) throw new Stop(1, `${address} calls itself ${clean(url?.origin ?? value)}. Nothing was sent there. Sign in at the address that it uses: frondsight login ${clean(url?.origin ?? "<address>")}`);
  return url.href;
}

export interface Said { status: number; text: string; headers: Headers }
/** No report comes near it. Whatever else stands at an address that was typed wrongly could send for ever. */
const MOST = 64 * 1024 * 1024;
async function whole(answer: Response, origin: string): Promise<string> {
  const parts: Uint8Array[] = []; let size = 0;
  for await (const part of (answer.body ?? []) as unknown as AsyncIterable<Uint8Array>) { size += part.length; if (size > MOST) throw new Stop(3, `${origin} sends more than any report has. Look whether the address is right.`); parts.push(part); }
  return new TextDecoder().decode(Buffer.concat(parts));
}
/** One request. Redirects are refused, because the token would go along to wherever they lead. */
export async function send(url: string, init: RequestInit = {}, seconds = 120): Promise<Said> {
  const { origin } = new URL(url);
  try {
    const answer = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(seconds * 1000) });
    if (answer.status >= 300 && answer.status < 400) { void answer.body?.cancel(); let to = ""; try { to = new URL(answer.headers.get("location") ?? "", url).origin; } catch { /* It leads nowhere. */ } throw new Stop(3, `${origin} sends on to ${to && to !== origin ? clean(to) : "another page"}, and a key is never sent after that.${to && to !== origin ? " If that is your FrondSight, sign in there." : ""}`); }
    return { status: answer.status, text: await whole(answer, origin), headers: answer.headers };
  } catch (error) {
    if (error instanceof Stop) throw error;
    const cause = (error as { cause?: { code?: string; errors?: { code?: string }[] } }).cause, code = cause?.code ?? cause?.errors?.[0]?.code ?? ((error as Error).name === "TimeoutError" ? `nothing for ${seconds} seconds` : "connection lost");
    throw new Stop(3, `${origin} does not answer (${code}).`);
  }
}
/** What came back as JSON. Something else is a page of a proxy, or another program at that address. */
export function read({ status, text }: Said, address: string): any {
  try { const said = JSON.parse(text); if (said && typeof said === "object") return said; } catch { /* Said below. */ }
  if ([429, 502, 503, 504].includes(status)) throw new Stop(3, `${address} is busy or starting (status ${status}). Try again in a minute.`);
  throw new Stop(3, `${address} answers, but not like FrondSight (status ${status}). Look whether the address is right, and whether it is running.`);
}

const many = (count: number) => `${count} ${count === 1 ? "second" : "seconds"}`;
/** Asks, and once more when the server says how long to wait. */
async function patient(url: string, init: RequestInit, tell: (line: string) => void): Promise<Said> {
  const first = await send(url, init); if (first.status !== 429 && first.status !== 503) return first;
  const wait = Math.ceil(Number(first.headers.get("retry-after"))); if (!(wait > 0 && wait <= 60)) return first;
  let why = "The server is busy."; try { why = clean(JSON.parse(first.text).error ?? why).replace(/ Wait .*$/, ""); } catch { /* Not in our words. */ }
  tell(`${why} Waiting ${many(wait)}.`); await new Promise(done => setTimeout(done, wait * 1000));
  return send(url, init);
}

/** What every answer of the server looks like in here. `text` is the answer word for word. */
export interface Answer { text: string; value: any }
export interface Server {
  address: string;
  list(): Promise<Command[]>;
  ask(command: Pick<Command, "name" | "kind" | "place" | "alone">, given: Record<string, unknown>, site?: string): Promise<Answer>;
}

/** With a key: the API, like every other program. */
function overApi(now: Connection, call: Call): Server {
  const { address } = now, api = async (path: string, init?: RequestInit): Promise<Answer> => { const said = await call(`${address}/api/v1/${path}`, init), value = read(said, address); if (said.status >= 400) throw new Stop(1, clean(value.error ?? `The server answers ${said.status}.`), value); return { text: said.text, value }; };
  return {
    address,
    async list() {
      const [reports, changes] = [await api("reports"), await api("changes")];
      const from = (kind: Command["kind"], { value }: Answer): Command[] => (Array.isArray(value) ? value : []).map(one => ({ name: String(one.name), kind, title: String(one.title ?? one.name), description: String(one.description ?? ""), settings: one.settings ?? one.fields ?? {}, required: one.required ?? [], open: one.open !== false, destroys: one.destroys === true, place: one.scope === "workspace" }));
      return [...from("report", reports), ...from("change", changes)];
    },
    ask({ name, kind, place }, given, site) {
      const query = new URLSearchParams(site && !place ? { site } : {});
      if (kind === "change") return api(`changes/${name}${query.size ? `?${query}` : ""}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(given) });
      for (const [key, value] of Object.entries(given)) {
        if (key === "filters") for (const [filter, values] of Object.entries(value as Record<string, string[]>)) for (const one of [values].flat()) query.append(`filter.${filter}`, String(one));
        else query.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
      }
      return api(`reports/${name}${query.size ? `?${query}` : ""}`);
    },
  };
}
/** Let in with a browser: the address of the assistants. The token of an app is good there and nowhere else, so what the server keeps from apps, it keeps from this one too. */
function overMcp(now: Connection, call: Call): Server {
  const { address } = now; let turn = 0;
  async function speak(method: string, params: object): Promise<any> {
    const said = await call(`${address}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++turn, method, params }) }), value = read(said, address);
    const wrong = value.error; if (said.status >= 400 || wrong) throw new Stop(1, clean(typeof wrong === "string" ? wrong : wrong?.message ?? `The server answers ${said.status}.`), typeof wrong === "string" ? value : { error: wrong?.message });
    return value.result;
  }
  return {
    address,
    async list() {
      const said = (await speak("tools/list", {}))?.tools, tools: any[] = Array.isArray(said) ? said : [], several = tools.some(one => one.inputSchema?.properties?.site);
      return tools.map((one): Command => { const { site, dry: _, ...settings } = one.inputSchema?.properties ?? {}; return { name: String(one.name), kind: one.annotations?.readOnlyHint === false ? "change" : "report", title: String(one.title ?? one.name), description: String(one.description ?? ""), settings, required: (one.inputSchema?.required ?? []).filter((name: string) => name !== "site"), open: true, destroys: one.annotations?.destructiveHint === true, place: several && !site, ...(several ? {} : { alone: true as const }) }; });
    },
    async ask({ name, place, alone }, given, site) {
      const result = await speak("tools/call", { name, arguments: { ...given, ...(site && !place && !alone ? { site } : {}) } }), text = String(result?.content?.[0]?.text ?? "");
      if (result?.isError) throw new Stop(1, clean(text), { error: text });
      return { text, value: read({ status: 200, text, headers: new Headers() }, address) };
    },
  };
}
type Call = (url: string, init?: RequestInit) => Promise<Said>;

const form = (fields: Record<string, string>): RequestInit => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
/** Asks the server for tokens. Whoever has them says what they are good for. */
export async function tokens(address: string, fields: Record<string, string>): Promise<Pick<Connection, "token" | "renewal" | "endsAt">> {
  // Shorter than a lock counts, see `alone`.
  const said = await send(`${address}/api/oauth/token`, form(fields), 30), value = read(said, address);
  if (said.status !== 200 || typeof value.access_token !== "string" || typeof value.refresh_token !== "string") throw new Ended(1, clean(value.error_description ?? value.error ?? "The server gave no token."), value);
  return { token: value.access_token, renewal: value.refresh_token, endsAt: Date.now() + (Number(value.expires_in) || 3600) * 1000 };
}
export const end = ({ address, client = "", renewal, token }: Connection): Promise<Said> => send(`${address}/api/oauth/revoke`, form({ client_id: client, token: renewal ?? token }));

const AGAIN = (address: string) => `Your sign-in has ended. Sign in again: frondsight login ${address}`;
/** The connection with a token that is good. Another command can have renewed it in the meantime, so the file is read again when nobody else can write it. */
async function renewed(old: Connection): Promise<Connection> {
  return alone(async () => {
    const now = connection(); if (!now || now.address !== old.address || now.kind !== "app" || !now.renewal || !now.client) throw new Stop(1, AGAIN(old.address));
    if (now.token !== old.token) return now;
    try { const next = { ...now, ...await tokens(now.address, { grant_type: "refresh_token", client_id: now.client, refresh_token: now.renewal }) }; keep(next); return next; }
    catch (error) { if (error instanceof Ended && ["invalid_grant", "invalid_client"].includes((error.body as { error?: string })?.error ?? "")) throw new Stop(1, AGAIN(old.address), error.body); throw error; }
  });
}

/** A server to ask with this connection. `kept` says whether it is the one in the file, which can be renewed. */
export function serverFor(first: Connection, kept: boolean, tell: (line: string) => void): Server {
  let now = first; const may = kept && first.kind === "app";
  const call: Call = async (url, init = {}) => {
    if (may && now.endsAt !== undefined && now.endsAt - Date.now() < 60_000) now = await renewed(now);
    const once = () => patient(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${now.token}` } }, tell);
    let said = await once();
    // A clock that is wrong, or a token that was changed in between.
    if (said.status === 401 && may) { now = await renewed(now); said = await once(); }
    if (said.status === 401) { let body: any; try { body = JSON.parse(said.text); } catch { /* A page of somebody else. */ } throw new Stop(1, first.kind === "app" ? AGAIN(now.address) : `${now.address} does not know this key. It was revoked, it has ended, or it belongs to another address.`, body); }
    return said;
  };
  return first.kind === "app" ? overMcp(first, call) : overApi(first, call);
}
