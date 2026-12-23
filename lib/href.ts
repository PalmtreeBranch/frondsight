/** The same page with some of its search parameters changed. A null takes one away. */
export function withQuery(path: string, query: Record<string, string | string[] | undefined>, changes: Record<string, string | string[] | null>): string {
  const next = new URLSearchParams(), put = (key: string, value: string | string[] | null | undefined) => { for (const item of Array.isArray(value) ? value : [value]) if (item) next.append(key, item); };
  for (const [key, value] of Object.entries(query)) if (!(key in changes)) put(key, value);
  for (const [key, value] of Object.entries(changes)) put(key, value);
  return next.size ? `${path}?${next}` : path;
}
