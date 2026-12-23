import { sql, tx, type Queryable } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { hmac, safeEqual } from "../core/secret.ts";
import { siteById } from "../core/sites.ts";
import { mailKey } from "../auth/rules.ts";
import { escapeHtml } from "./fill.ts";

/**
 * Every mail about a site ends with a link to get no more of its kind. Opening the link changes nothing, because programs that
 * look for viruses open every link: it shows a button. The button and the "Unsubscribe" of a mail program send something there,
 * and that stops the mails, without signing in. Of the address only a mark is kept, which means nothing without APP_SECRET.
 */
export const STOPPABLE = { alerts: "alerts", weekly: "the summary of each week", monthly: "the summary of each month" } as const;
export type StopKind = keyof typeof STOPPABLE;
/** Which mails, and whose. */
export interface Stop { site: string; kind: StopKind; hash: string }

const isKind = (kind: string): kind is StopKind => Object.hasOwn(STOPPABLE, kind);
/** For somebody who is signed in and changes it for their own address. Otherwise it comes out of the link. */
export const stopOf = (siteId: string, kind: StopKind, address: string): Stop => ({ site: siteId, kind, hash: hmac(mailKey(address), "mail stop") });
const sign = ({ site, kind, hash }: Stop) => hmac(JSON.stringify([site, kind, hash]), "stop link").slice(0, 27);

/** The link for one kind of mail about one site to one address. Empty without PUBLIC_URL, because then nobody knows where this install is. */
export function stopLink(siteId: string, kind: StopKind, address: string): string {
  const stop = stopOf(siteId, kind, address);
  return publicUrl() ? `${publicUrl()}/api/unsubscribe?t=${encodeURIComponent([siteId, kind, stop.hash, sign(stop)].join("."))}` : "";
}
/** What a link says, or null when it is not one of ours. */
export function readStop(token: unknown): Stop | null {
  if (typeof token !== "string" || token.length > 300) return null;
  const [, site, kind, hash, signed] = /^(.{1,100})\.([a-z]{1,20})\.([\w-]{43})\.([\w-]{27})$/s.exec(token) ?? [];
  if (!site || !isKind(kind)) return null;
  const stop = { site, kind, hash };
  return safeEqual(signed, sign(stop)) ? stop : null;
}
/** For the head of the mail. A mail program shows its own button for it, and asks for https. */
export const stopHeaders = (link: string): Record<string, string> => (link.startsWith("https://") ? { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {});

/** No more of these, or all of them again. Twice is the same as once, and a site that is gone sends nothing anyway. */
export async function setStop({ site, kind, hash }: Stop, stopped: boolean): Promise<void> {
  if (stopped) await sql("insert into frondsight.mail_stops (site_id, kind, address_hash) select id, $2, $3 from frondsight.sites where id = $1 on conflict do nothing", [site, kind, hash]);
  else await sql("delete from frondsight.mail_stops where site_id = $1 and kind = $2 and address_hash = $3", [site, kind, hash]);
}
/** Those of the addresses that still want this kind of mail. Ask it right before a mail goes out. */
export async function stillWant(siteId: string, kind: StopKind, addresses: string[]): Promise<string[]> {
  if (!addresses.length) return [];
  const hashes = addresses.map(address => stopOf(siteId, kind, address).hash), stopped = new Set((await sql("select address_hash from frondsight.mail_stops where site_id = $1 and kind = $2 and address_hash = any($3)", [siteId, kind, hashes])).map(row => row.address_hash));
  return addresses.filter((_, i) => !stopped.has(hashes[i]));
}
/** What each of the addresses stopped, for the page where they are chosen, so that nobody wonders why somebody gets nothing. */
export async function stoppedBy(siteId: string, addresses: string[]): Promise<Record<string, StopKind[]>> {
  const rows = addresses.length ? await sql("select kind, address_hash from frondsight.mail_stops where site_id = $1 and address_hash = any($2) order by kind", [siteId, addresses.map(address => stopOf(siteId, "alerts", address).hash)]) : [];
  return Object.fromEntries(addresses.map(address => [address, rows.filter(row => row.address_hash === stopOf(siteId, "alerts", address).hash && isKind(row.kind)).map(row => row.kind)]));
}
/** Somebody has a new address and still does not want what they stopped. Give it the transaction that changes the address. */
export async function moveStops(from: string, to: string, db?: Queryable): Promise<void> {
  const old = stopOf("", "alerts", from).hash, now = stopOf("", "alerts", to).hash;
  if (old === now) return;
  const move = async (at: Queryable) => {
    await at.query("insert into frondsight.mail_stops (site_id, kind, address_hash, at) select site_id, kind, $2, at from frondsight.mail_stops where address_hash = $1 on conflict do nothing", [old, now]);
    await at.query("delete from frondsight.mail_stops where address_hash = $1", [old]);
  };
  await (db ? move(db) : tx(move));
}

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const page = (status: number, title: string, text: string, button?: { label: string; to: string; quiet?: boolean }, hint = "") => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · FrondSight</title><style>
:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#fff;color:#1a1d1b}main{box-sizing:border-box;width:100%;max-width:440px;padding:24px;overflow-wrap:anywhere}
h1{font-size:20px;font-weight:500;margin:0 0 8px}p{margin:0 0 20px;color:#5b635e}button{font:inherit;min-height:44px;padding:0 18px;border:1px solid #1a1d1b;border-radius:10px;background:#1a1d1b;color:#fff;cursor:pointer}button.quiet{background:none;color:inherit}small{display:block;margin-top:20px;font-size:13px;color:#5b635e}
@media(prefers-color-scheme:dark){body{background:#090c0a;color:#eef1ee}p,small{color:#9aa39d}button{background:#eef1ee;border-color:#eef1ee;color:#090c0a}button.quiet{border-color:#3a423d}}
</style></head><body><main><h1>${title}</h1><p>${escapeHtml(text)}</p>${button ? `<form method="post" action="${escapeHtml(button.to)}"><button${button.quiet ? ' class="quiet"' : ""}>${button.label}</button></form>` : ""}${hint ? `<small>${hint}</small>` : ""}</main></body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": POLICY, "referrer-policy": "no-referrer", "x-robots-tag": "noindex" } });

/**
 * What `app/api/unsubscribe/route.ts` answers. The whole right to do it stands behind "?" in the address, where no log keeps it.
 * There is no limit for how often: a wrong link costs one signature and no look in the database, and many people stop their
 * mails from the same few addresses of a large mail service.
 */
export async function answerStop(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams, token = asked.get("t"), stop = readStop(token);
  if (!stop) return page(400, "This link does not work", "Open the whole link from the mail. If it still does not work, ask somebody who can change the settings of the site to take you off the list.");
  const site = await siteById(stop.site), what = `${STOPPABLE[stop.kind]}${site ? ` for ${site.name}` : ""}`, to = `?t=${encodeURIComponent(token!)}`, again = { label: "Send them again", to: `${to}&again=1`, quiet: true };
  if (request.method === "POST") {
    const stopped = !asked.has("again");
    await setStop(stop, stopped);
    return stopped ? page(200, "Stopped", `This address no longer gets ${what}.`, again) : page(200, "They can come again", `Nothing keeps ${what} from this address any more.`, { label: "Stop these mails", to, quiet: true });
  }
  const [there] = await sql("select 1 from frondsight.mail_stops where site_id = $1 and kind = $2 and address_hash = $3", [stop.site, stop.kind, stop.hash]);
  if (there) return page(200, "Stopped", `This address no longer gets ${what}.`, again);
  return page(200, "Stop these mails", `Press the button, and this address no longer gets ${what}.`, { label: "Stop these mails", to }, "Nothing changes before you press the button. Mails about your account still come.");
}
