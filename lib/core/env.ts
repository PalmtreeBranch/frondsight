const told = new Set<string>();
const tell = (name: string, text: string) => { if (told.has(name)) return; told.add(name); console.warn(`[frondsight] ${name} ${text}`); };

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
