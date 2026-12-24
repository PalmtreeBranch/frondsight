import { one, sql } from "../core/db.ts";
import { callOut, OutsideProblem, type Answer, type Call } from "../core/outside.ts";
import type { Chore } from "./types.ts";

/**
 * The picture of a site, by which somebody finds it in a list faster than by its name. It comes from the first of its domains:
 * what the home page names as its icon, or else /favicon.ico. Nobody but that site is asked for it, and it is kept here, so that
 * no browser of a member ever calls there. Without one a site has the first letter of its name.
 */
export const ICON = "icon";
/** For how long one call is waited for, and after how long no new one begins. Together they stay below the time of a chore. */
const WAIT = 5_000, LAST = 12_000;
/** What is read of the page, how large a picture may be, and how many of those that it names are tried. */
const PAGE = 500_000, PICTURE = 100_000, TRIED = 3;

/** By what it begins with, whatever it is called. An SVG is none of them, because it can hold a script. */
export function pictureType(bytes: Buffer): string | undefined {
  const starts = (hex: string, at = 0) => bytes.subarray(at, at + hex.length / 2).toString("hex") === hex;
  if (starts("89504e470d0a1a0a")) return "image/png";
  if (starts("ffd8ff")) return "image/jpeg";
  if (starts("474946383761") || starts("474946383961")) return "image/gif";
  if (starts("52494646") && starts("57454250", 8)) return "image/webp";
  // The number of pictures in it comes next, and none is no picture.
  if (starts("00000100") && bytes.length > 6 && bytes.readUInt16LE(4) > 0) return "image/x-icon";
  return undefined;
}

/** The value of one attribute, however it is quoted. A tag that goes on for longer than any real one is not read. */
const valueOf = (tag: string, name: string) => { const found = new RegExp(`[\\s"'/]${name}\\s{0,9}=\\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag); return (found?.[1] ?? found?.[2] ?? found?.[3])?.trim().replace(/&(?:amp|#38|#x26);/gi, "&"); };
/** A sharp screen draws the tile with 44 pixels or more: the smallest that has as many is best, then what a phone puts among its apps, then the largest of the small ones. */
const rank = (size: number, touch: boolean) => (size >= 44 ? size + (touch ? 5_000 : 0) : 20_000 - size);
/** The addresses of the pictures that a page names, the one that suits a small tile best first. One for a dark window comes last, because the tile is light. */
export function iconsIn(page: string, address: string): string[] {
  const from = URL.parse(valueOf(/<base\b[^<>]{1,2000}>/i.exec(page)?.[0] ?? "", "href") ?? "", address) ?? address, found: { href: string; rank: number }[] = [];
  for (const [tag] of page.matchAll(/<link\b[^<>]{1,2000}>/gi)) {
    const kind = valueOf(tag, "rel")?.toLowerCase().split(/\s+/) ?? [], touch = kind.some(word => /^apple-touch-icon(-precomposed)?$/.test(word)), href = valueOf(tag, "href"), url = href && URL.parse(href, from);
    if (!(touch || kind.includes("icon")) || !url || !/^https?:$/.test(url.protocol) || /\.svgz?$/i.test(url.pathname) || /svg/i.test(valueOf(tag, "type") ?? "")) continue;
    // A browser asks for it over an encrypted line as well, on a page that came over one.
    url.protocol = "https:";
    const sizes = [...(valueOf(tag, "sizes") ?? "").matchAll(/(\d{1,4})x\d/gi)].map(size => Number(size[1]));
    found.push({ href: url.href, rank: rank(sizes.length ? Math.max(...sizes) : touch ? 180 : 32, touch) + (/dark/i.test(valueOf(tag, "media") ?? "") ? 40_000 : 0) });
  }
  return [...new Set(found.sort((a, b) => a.rank - b.rank).map(({ href }) => href))];
}

export interface Picture { type: string; body: Buffer }
/** Asks a domain for its picture. Undefined when it has none, or when nobody answered there. */
export async function pictureOf(host: string, signal: AbortSignal): Promise<Picture | undefined> {
  const began = performance.now(), ask = async (address: string, call: Call): Promise<Answer | undefined> => {
    try { return await callOut(address, { guard: true, follow: 4, timeout: WAIT, signal, ...call }); } catch (error) { if (error instanceof OutsideProblem) return undefined; throw error; }
  };
  const home = (name: string) => ask(`https://${name}/`, { most: PAGE, cut: true, headers: { accept: "text/html,*/*;q=.1" } });
  // A domain is written down without its www, and some answer only with it.
  const page = (await home(host)) ?? (host.startsWith("www.") ? undefined : await home(`www.${host}`));
  if (!page) return undefined;
  for (const address of [...(page.ok ? iconsIn(page.text(), page.address).slice(0, TRIED) : []), new URL("/favicon.ico", page.address).href]) {
    if (performance.now() - began > LAST) break;
    const answer = await ask(address, { most: PICTURE, headers: { accept: "image/png,image/webp,image/jpeg,image/gif,image/x-icon,*/*;q=.1" } }), type = answer?.ok && pictureType(answer.body);
    if (type) return { type, body: answer.body };
  }
  return undefined;
}

/**
 * Whose picture is wanted: nobody asked for it yet, or the first domain is another one now. After that it is asked for again
 * once in a while, more often where there was none. A new site is often not online yet, or not finished, so it is asked every day.
 * Names that end with .example are made up, such as that of the demo.
 */
const WANTED = `select s.id from frondsight.sites s join frondsight.workspaces w on w.id = s.workspace_id left join frondsight.site_icons i on i.site_id = s.id
  where cardinality(s.hostnames) > 0 and s.hostnames[1] not like '%.example' and s.closed_at is null and w.closed_at is null and w.suspended_at is null and (i.site_id is null or i.host <> s.hostnames[1]
    or i.asked_at < now() - case when i.type is not null then interval '90 days' when s.created_at > now() - interval '30 days' then interval '1 day' else interval '30 days' end)`;
export const icons: Chore = {
  id: ICON, everyMinutes: 60, outside: true, sites: WANTED,
  async run(site, { signal }) {
    // Asked again here, because what the process remembers of a site can be some seconds old.
    const host = (await one<{ host: string | null }>("select hostnames[1] as host from frondsight.sites where id = $1", [site?.id]))?.host;
    if (!host) return;
    const found = await pictureOf(host, signal);
    // A site that is down for an hour, or names a broken picture for a day, keeps the one it had. Another domain never does.
    await sql(`insert into frondsight.site_icons as i (site_id, host, type, body) select s.id, $2, $3, $4 from frondsight.sites s where s.id = $1 on conflict (site_id) do update set host = excluded.host, asked_at = now(),
      type = case when excluded.type is null and i.host = excluded.host then i.type else excluded.type end, body = case when excluded.type is null and i.host = excluded.host then i.body else excluded.body end`, [site!.id, host, found?.type ?? null, found?.body ?? null]);
  },
};
