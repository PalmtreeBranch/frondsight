"use client";
import { startTransition, use, useEffect, useState } from "react";
import type { Coming } from "@/lib/page.ts";
import { usePart } from "./use-query.ts";

/**
 * A list that comes after the figures of its page (`later` in lib/page.ts). The first one is waited for in a Suspense. After that
 * the old one stays until the next one is there, so nothing jumps and the focus keeps its place. The second answer says whether
 * what is shown is still the old one.
 */
export function useComing<T>({ address, come }: Coming<T>) {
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
