"use client";
import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>(), here = new Map<string, string>();
const watch = (changed: () => void) => { listeners.add(changed); window.addEventListener("storage", changed); return () => { listeners.delete(changed); window.removeEventListener("storage", changed); }; };
const read = (name: string) => { try { return localStorage.getItem(`frondsight-${name}`) ?? here.get(name); } catch { return here.get(name); } };

/** A choice about how something looks, which stays on this device. Every place that uses the same name changes at once, and where nothing can be stored it holds until the page is closed. */
export function useRemembered<T extends string>(name: string, first: T, all: readonly T[]): [T, (value: T) => void] {
  const value = useSyncExternalStore(watch, () => { const kept = read(name) as T; return all.includes(kept) ? kept : first; }, () => first);
  return [value, useCallback((next: T) => { here.set(name, next); try { localStorage.setItem(`frondsight-${name}`, next); } catch {} for (const changed of listeners) changed(); }, [name])];
}
