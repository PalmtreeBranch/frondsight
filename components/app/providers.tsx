"use client";
import Link from "next/link";
import { createContext, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { sawNews } from "@/app/actions/help";
import { ArcProvider } from "@/components/arc/lib/arc-provider";
import Toast from "@/components/arc/toast/toast";
import { setTheme } from "./theme.ts";
import { useRemembered } from "./use-remembered.ts";
import { ui } from "./ui";

/** What kind of install this is, for whatever runs in a browser, where `hosted()` is always false. On a service `support` is whom to write to, and `operator` who runs it. */
export interface Service { hosted: boolean; support: string | null; operator?: string | null }
const ServiceContext = createContext<Service>({ hosted: false, support: null });
export const useService = () => useContext(ServiceContext);

const ToastContext = createContext<(title: string, description?: string) => void>(() => {});
/** Confirms something that finished. Problems are shown next to what caused them instead. What takes longer to read stays longer. */
export const useToast = () => useContext(ToastContext);

const NewsContext = createContext({ fresh: false, open: () => {} });
/** `fresh` is whether whoever is signed in has not opened the newest version yet. `open` says that they have, and takes the mark away at once. */
export const useNews = () => useContext(NewsContext);

export function Providers({ service, news = false, children }: { service: Service; news?: boolean; children: ReactNode }) {
  // Kept here and not in the menu, which is another one on the next page.
  const [seen, setSeen] = useState(false), fresh = news && !seen, open = useCallback(() => { if (fresh) { setSeen(true); startTransition(async () => { await sawNews(); }); } }, [fresh]);
  const [toast, setToast] = useState<{ title: string; description?: string; open: boolean } | null>(null);
  const show = useCallback((title: string, description?: string) => setToast({ title, description, open: true }), []);
  // Next leaves a page that is not there to the browser, and what React puts into a head there does not run.
  useLayoutEffect(() => { if (!document.documentElement.dataset.theme) setTheme(); }, []);
  // Many computers turn dark in the evening, while the page is open. A theme that somebody has chosen stays.
  useEffect(() => { const system = matchMedia("(prefers-color-scheme: dark)"); system.addEventListener("change", setTheme); return () => system.removeEventListener("change", setTheme); }, []);
  return <ArcProvider link={Link}>
    <ServiceContext.Provider value={service}><NewsContext.Provider value={useMemo(() => ({ fresh, open }), [fresh, open])}><ToastContext.Provider value={show}>{children}</ToastContext.Provider></NewsContext.Provider></ServiceContext.Provider>
    <div className={ui.toaster}>{toast && <Toast title={toast.title} description={toast.description} open={toast.open} duration={Math.max(4_500, 60 * `${toast.title} ${toast.description ?? ""}`.length)} onOpenChange={open => setToast(current => current && { ...current, open })} />}</div>
  </ArcProvider>;
}

const watch = (change: () => void) => {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
};
export function useTheme() {
  const theme = useSyncExternalStore(watch, () => document.documentElement.dataset.theme ?? "light", () => "light");
  // Null follows the system, which is how everybody begins.
  const [kept, keep] = useRemembered("theme", "system", ["system", "light", "dark"] as const);
  return useMemo(() => ({ theme, system: kept === "system", follow: (on: boolean) => { keep(on ? "system" : theme === "dark" ? "dark" : "light"); setTheme(); }, toggle: () => { const next = theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = next; keep(next); } }), [theme, kept, keep]);
}
