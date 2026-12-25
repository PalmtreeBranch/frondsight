import { Busy } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";
import { isoDate } from "../query/range.ts";
import { didYouMean, quoted, Wrong } from "../reports/wrong.ts";
import { pages, running } from "../workspace/download.ts";
import { conversionFile, type ConversionAsk, type ConversionFile, type ConversionPlatform } from "./conversions.ts";

/** Makes the file for the page and for a program. Only one is made at a time for a workspace, beside everything else that somebody downloads there. */
export async function takeConversions(site: Site, asked: ConversionAsk): Promise<ConversionFile> {
  const key = site.workspace_id;
  if (running.has(key)) throw new Busy("Another download of this workspace is running. Try again in a few seconds.");
  running.add(key);
  try { return await pages.run(key, () => conversionFile(site, asked)); } finally { running.delete(key); }
}

const PLATFORMS: readonly ConversionPlatform[] = ["google", "microsoft"], KNOWN = ["platform", "from", "to", "signup", "purchase", "consent"];
export const isPlatform = (value: unknown): value is ConversionPlatform => PLATFORMS.includes(value as ConversionPlatform);
/** The days that somebody gets who names none: today and the 29 before. */
export const lastDays = (site: Site, now = new Date()) => ({ from: isoDate(new Date(now.getTime() - 29 * 86_400_000), site.timezone), to: isoDate(now, site.timezone) });

/** What stands in an address, checked. An empty name leaves that kind out. */
export function conversionsAsked(site: Site, search: URLSearchParams, now = new Date()): ConversionAsk {
  const asked: Record<string, string> = {};
  for (const [name, value] of search) {
    if (!KNOWN.includes(name)) throw new Wrong("unknown_argument", `There is no setting called ${quoted(name)}.${didYouMean(name, KNOWN) || ` The settings are ${KNOWN.slice(0, -1).join(", ")} and ${KNOWN.at(-1)}.`}`, { field: name.slice(0, 80), known: KNOWN });
    if (Object.hasOwn(asked, name)) throw new Wrong("twice", `${name} is there twice.`, { field: name });
    asked[name] = value;
  }
  const { platform, from, to, signup = "Signup", purchase = "Purchase", consent = "false" } = asked, days = lastDays(site, now);
  if (!isPlatform(platform)) throw new Wrong(platform ? "wrong_value" : "missing", "platform must be google or microsoft.", { field: "platform", known: PLATFORMS });
  if (consent !== "true" && consent !== "false") throw new Wrong("wrong_value", "consent must be true or false.", { field: "consent", known: ["true", "false"] });
  return { platform, from: from ?? days.from, to: to ?? days.to, names: { signup, purchase }, consent: consent === "true", now };
}
