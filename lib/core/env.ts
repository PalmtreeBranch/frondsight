const told = new Set<string>();
const tell = (name: string, text: string) => { if (told.has(name)) return; told.add(name); console.warn(`[frondsight] ${name} ${text}`); };

/** What HOSTED says, or nothing for a word that is neither yes nor no. */
export function hostedSays(): boolean | undefined {
  const word = (process.env.HOSTED ?? "").trim().toLowerCase();
  return ["on", "true", "yes", "1"].includes(word) ? true : ["", "off", "false", "no", "0"].includes(word) ? false : undefined;
}
/**
 * Whether this install serves many customers, each in a workspace of their own. Asked anew every time, so tests can switch it.
 * A word that nobody understands counts as yes, and `checkStart` stops over it: a typing mistake must never turn many
 * customers into one team. It works on the server only. In a browser it is always false.
 */
export const hosted = () => hostedSays() !== false;

/** Whether the host puts this process to sleep as soon as nobody waits for an answer, as Vercel and AWS Lambda do. Nothing can go on in the background there: /api/cron does it. */
export const sleeps = () => !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

/** Where people reach this install, or "". A scheme that was left out, a slash at the end and capitals are all put right. */
export function publicUrl(): string {
  const text = process.env.PUBLIC_URL?.trim();
  if (!text) return "";
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (/^https?:$/.test(url.protocol)) return url.origin;
  } catch { /* Told below. */ }
  tell("PUBLIC_URL", "is not an address such as https://analytics.example.com, so it is left out.");
  return "";
}

/** A number from the environment. A value that makes no sense is reported once and replaced, so a typo never stops the server. */
export function numberEnv(name: string, fallback: number, min: number, max: number): number {
  const text = process.env[name]?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (Number.isFinite(value) && value >= min && value <= max) return value;
  tell(name, `must be a number from ${min} to ${max}. Using ${fallback}.`);
  return fallback;
}
