/**
 * A table as CSV. A spreadsheet runs a cell that begins with one of these signs as a formula, and visitors choose what a
 * campaign is called, so such a text gets an apostrophe in front.
 */
const cell = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : "";
  const text = value instanceof Date ? value.toISOString() : typeof value === "object" ? JSON.stringify(value) : String(value), safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Starts with a mark that tells Excel the text is UTF-8. */
export const toCsv = (head: string[], rows: unknown[][]): string => `\ufeff${[head, ...rows].map(row => row.map(cell).join(",")).join("\r\n")}\r\n`;
