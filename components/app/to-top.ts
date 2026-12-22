/** The shell scrolls inside itself, so a page has to be sent back to its top by hand. */
export function toTop(from: HTMLElement | null) {
  for (let node = from; node; node = node.parentElement) if (node.scrollTop > 0) { node.scrollTop = 0; return; }
}
