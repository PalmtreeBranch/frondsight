/** The same page with some of its search parameters changed. A null takes one away. */
export function withQuery(path: string, query: Record<string, string | string[] | undefined>, changes: Record<string, string | null>): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (typeof value === "string" && value && !(key in changes)) next.set(key, value);
  for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value);
  return next.size ? `${path}?${next}` : path;
}
