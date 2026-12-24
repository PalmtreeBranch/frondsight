"use client";
import { useRef } from "react";

/** For a window that no trigger of its own opens. What had the focus gets it back. After `left`, or once that is gone, the page itself does. */
export function useFocusBack() {
  const from = useRef<Element | null>(null);
  return {
    left: () => { from.current = null; },
    focus: {
      onOpenAutoFocus: () => { from.current = document.activeElement; },
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault();
        const had = from.current, to = had?.isConnected && had !== document.body ? had : document.querySelector("main");
        if (to instanceof HTMLElement) to.focus({ preventScroll: true });
      },
    },
  };
}
