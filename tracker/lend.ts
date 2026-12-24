/** What stands on the page now because of `lend`. */
const lent = /* @__PURE__ */ new Set<string>();

/**
 * Something on the page says more for one second: a link, a button or a form takes along who comes. Not shorter, because some pages go
 * there a moment later by themselves. What somebody copies afterwards has nothing in it.
 */
export function lend(from: Element | null, name: string, change: (before: string) => string | undefined) {
  const before = from && from.getAttribute(name);
  let now: string | undefined;
  try { now = change(before || ""); } catch { /* It says nothing that we understand, and stays as it is. */ }
  // Pressed twice within the second, it has everything already.
  if (!from || !now || now === before || lent.has(before!)) return;
  from.setAttribute(name, now); lent.add(now);
  setTimeout(() => {
    lent.delete(now);
    if (from.getAttribute(name) === now) before === null ? from.removeAttribute(name) : from.setAttribute(name, before);
  }, 1_000);
}
