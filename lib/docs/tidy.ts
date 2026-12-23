/** JSON that can be read: whatever fits on a line stands on one, and the rest is broken up. A box of the documentation holds 71 letters. */
export function tidy(value: unknown, width = 71, inset = 0, before = 0): string {
  const line = inline(value);
  if (value === null || typeof value !== "object" || inset + before + line.length <= width) return line;
  const inner = " ".repeat(inset + 2), list = Array.isArray(value), parts = list ? value.map(one => tidy(one, width, inset + 2, 1)) : Object.entries(value).map(([key, one]) => `${JSON.stringify(key)}: ${tidy(one, width, inset + 2, key.length + 5)}`);
  return `${list ? "[" : "{"}\n${parts.map(part => inner + part).join(",\n")}\n${" ".repeat(inset)}${list ? "]" : "}"}`;
}
function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const parts = Object.entries(value).filter(([, one]) => one !== undefined).map(([key, one]) => `${JSON.stringify(key)}: ${inline(one)}`);
  return parts.length ? `{ ${parts.join(", ")} }` : "{}";
}
