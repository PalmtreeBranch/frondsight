const told = new Set<string>();

/** A number from the environment. A value that makes no sense is reported once and replaced, so a typo never stops the server. */
export function numberEnv(name: string, fallback: number, min: number, max: number): number {
  const text = process.env[name]?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (Number.isFinite(value) && value >= min && value <= max) return value;
  if (!told.has(name)) { told.add(name); console.warn(`[frondsight] ${name} must be a number from ${min} to ${max}. Using ${fallback}.`); }
  return fallback;
}
