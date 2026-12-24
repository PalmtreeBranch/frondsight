"use client";
import { startTransition, use, useEffect, useState } from "react";
import type { Coming as List } from "@/lib/page.ts";
import { usePart } from "./use-query.ts";

/**
 * A list that comes after the figures of its page (`later` in lib/page.ts). The first one is waited for in a Suspense. After that
 * the old one stays until the next one is there, so nothing jumps and the focus keeps its place. The second answer says whether
 * what is shown is still the old one.
 */
export function useComing<T>({ address, come }: List<T>) {
  const [shown, show] = useState(come), coming = shown !== come;
  useEffect(() => {
    if (!coming) return;
    let gone = false;
    const there = () => { if (!gone) startTransition(() => show(come)); };
    // What went wrong is thrown by `use`.
    come.then(there, there);
    return () => { gone = true; };
  }, [come, coming]);
  usePart(coming, address);
  return [use(shown), coming] as const;
}

/** Stands where a part of a page is still to come. */
export function Coming({ address }: { address: string }) { usePart(true, address); return null; }
/** The same for a whole page, on the screen that is shown until it is there. The address says which one that is. */
export function PageComing() {
  const [address, name] = useState("");
  useEffect(() => name(window.location.pathname + window.location.search), []);
  usePart(true, address);
  return null;
}
