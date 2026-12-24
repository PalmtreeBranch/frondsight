import { hosted } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import { limits } from "../ingest/ratelimit.ts";
import { escapeHtml } from "./fill.ts";
import { isStopped, readStop, setStop, STOPPABLE } from "./stops.ts";

/** The page behind the link at the end of a mail. It needs nobody to sign in and no script, and it loads nothing. */
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const page = (status: number, title: string, text: string, button?: { label: string; to: string; quiet?: boolean }, hint = "") => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · FrondSight</title><style>
:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#fff;color:#1a1d1b}main{box-sizing:border-box;width:100%;max-width:440px;padding:24px;overflow-wrap:anywhere}
h1{font-size:20px;font-weight:500;margin:0 0 8px}p{margin:0 0 20px;color:#5b635e}button{font:inherit;min-height:44px;padding:0 18px;border:1px solid #1a1d1b;border-radius:10px;background:#1a1d1b;color:#fff;cursor:pointer}button.quiet{background:none;color:inherit}small{display:block;margin-top:20px;font-size:13px;color:#5b635e}
@media(prefers-color-scheme:dark){body{background:#090c0a;color:#eef1ee}p,small{color:#9aa39d}button{background:#eef1ee;border-color:#eef1ee;color:#090c0a}button.quiet{border-color:#3a423d}}
</style></head><body><main><h1>${title}</h1><p>${escapeHtml(text)}</p>${button ? `<form method="post" action="${escapeHtml(button.to)}"><button${button.quiet ? ' class="quiet"' : ""}>${button.label}</button></form>` : ""}${hint ? `<small>${hint}</small>` : ""}</main></body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": POLICY, "referrer-policy": "no-referrer", "x-robots-tag": "noindex" } });

/**
 * What `app/api/unsubscribe/route.ts` answers. The whole right to do it stands behind "?" in the address, where no log keeps it.
 * It counts by link and not by where somebody comes from, because the POST of a mail program comes from the few addresses of
 * its maker, for everybody who uses it. A wrong link costs one signature and no look in the database.
 */
export async function answerStop(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams, token = asked.get("t"), stop = readStop(token);
  if (!stop) return page(400, "This link does not work", "Open the whole link from the mail. If it still does not work, ask somebody who can change the settings of the site to take you off the list.");
  if (!limits.link.allow(`${stop.site} ${stop.kind} ${stop.hash}`)) return page(429, "Too many tries", "Wait a minute, then open the link again.");
  const to = `?t=${encodeURIComponent(token!)}`, again = { label: "Send them again", to: `${to}&again=1`, quiet: true };
  if (stop.kind === "morning") {
    if (request.method === "POST") await setStop(stop, true);
    if (await isStopped(stop)) return page(200, "Stopped", "This address no longer gets the numbers of every morning.", undefined, `You can switch them on again ${hosted() ? "in your account" : "in the settings of a site, under Team"}.`);
    return page(200, "Stop these mails", "Press the button, and this address no longer gets the numbers of every morning.", { label: "Stop these mails", to }, "Nothing changes before you press the button.");
  }
  const site = await siteById(stop.site), what = `${STOPPABLE[stop.kind]}${site ? ` for ${site.name}` : ""}`;
  if (request.method === "POST") {
    const stopped = !asked.has("again");
    await setStop(stop, stopped);
    return stopped ? page(200, "Stopped", `This address no longer gets ${what}.`, again) : page(200, "They can come again", `Nothing keeps ${what} from this address any more.`, { label: "Stop these mails", to, quiet: true });
  }
  if (await isStopped(stop)) return page(200, "Stopped", `This address no longer gets ${what}.`, again);
  // On an install of one's own an address can stand in the settings of a site without an account.
  return page(200, "Stop these mails", `Press the button, and this address no longer gets ${what}.`, { label: "Stop these mails", to }, `Nothing changes before you press the button.${hosted() ? " Mails about your account still come." : ""}`);
}
