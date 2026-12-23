/**
 * The scripts that a customer pastes at Google Ads and Microsoft Advertising. They are plain files under `public/scripts`, the
 * same for everybody and without a secret. The settings are written in by the browser, because the key is seen only there, and
 * only once.
 */
export const SCRIPTS = { google: "/scripts/google-ads.js", microsoft: "/scripts/microsoft-ads.js" } as const;
export type ScriptPlatform = keyof typeof SCRIPTS;
export interface ScriptSettings {
  /** The address of this install. */ address: string;
  /** A key that can send ad spend and nothing else. Without it `fs_write_...` stays there, for a script that is shown once more. */ key?: string;
  /** Older days, once: the first of them as 2026-01-01. */ firstDay?: string;
  /** Only for a manager account: the number of each account to send, with the key of its own site, or "" for the key above. */ accounts?: Record<string, string>;
  /** Only for a currency that the site does not count: what one unit of it is worth in that of the site. */ rates?: Record<string, number>;
}

/** The script with the settings of a customer in it. Throws a sentence about a setting that cannot be right. */
export function fillScript(code: string, { address, key, firstDay, accounts = {}, rates = {} }: ScriptSettings): string {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error("Set the public address of FrondSight first. The script needs it.");
  if (key !== undefined && !/^[\w.-]{8,200}$/.test(key)) throw new Error("That does not look like a key.");
  if (firstDay && (!/^\d{4}-\d\d-\d\d$/.test(firstDay) || Number.isNaN(Date.parse(firstDay)))) throw new Error("Give the first day as 2026-01-01.");
  for (const id of Object.keys(accounts)) if (!/^\d[\d-]{2,20}$/.test(id)) throw new Error(`"${id}" is not the number of an account.`);
  for (const [currency, rate] of Object.entries(rates)) if (!/^[A-Z]{3}$/.test(currency) || !(rate > 0 && rate < 1e9)) throw new Error("Give a rate as a currency and a number, such as USD and 9.42.");
  const set: Record<string, unknown> = { FRONDSIGHT: url.href.replace(/\/+$/, ""), ...(key ? { WRITE_KEY: key } : {}), ...(firstDay ? { FIRST_DAY: firstDay } : {}), ...(Object.keys(accounts).length ? { ACCOUNTS: accounts } : {}), ...(Object.keys(rates).length ? { RATES: rates } : {}) };
  return Object.entries(set).reduce((text, [name, value]) => {
    const line = new RegExp(`^(const|var) ${name} = [^;]*;`, "m");
    if (!line.test(text)) throw new Error(`There is no ${name} in the script.`);
    return text.replace(line, (_, word) => `${word} ${name} = ${JSON.stringify(value, null, 2)};`);
  }, code);
}
