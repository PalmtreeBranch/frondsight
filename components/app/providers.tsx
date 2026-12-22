"use client";
import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArcProvider } from "@/components/arc/lib/arc-provider";
import Toast from "@/components/arc/toast/toast";
import { ui } from "./ui";

const ToastContext = createContext<(title: string, description?: string) => void>(() => {});
/** Confirms something that finished. Problems are shown next to what caused them instead. */
export const useToast = () => useContext(ToastContext);

export function Providers({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ title: string; description?: string; open: boolean } | null>(null);
  const show = useCallback((title: string, description?: string) => setToast({ title, description, open: true }), []);
  return <ArcProvider link={Link}>
    <ToastContext.Provider value={show}>{children}</ToastContext.Provider>
    <div className={ui.toaster}>{toast && <Toast title={toast.title} description={toast.description} open={toast.open} onOpenChange={open => setToast(current => current && { ...current, open })} />}</div>
  </ArcProvider>;
}

const watch = (change: () => void) => {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
};
export function useTheme() {
  const theme = useSyncExternalStore(watch, () => document.documentElement.dataset.theme ?? "light", () => "light");
  return useMemo(() => ({ theme, toggle: () => { const next = theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = next; try { localStorage.setItem("frondsight-theme", next); } catch { /* private window */ } } }), [theme]);
}
