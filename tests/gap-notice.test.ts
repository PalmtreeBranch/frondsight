import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GapNotice } from "@/components/app/gap-notice";

const open = vi.hoisted(() => ({ url: new URL("http://localhost/s1") }));
vi.mock("next/navigation", () => ({ usePathname: () => open.url.pathname, useSearchParams: () => open.url.searchParams }));

const gap = (day: string, refused = 1, slowed = 0) => ({ day, refused, slowed });
/** What stands above a page, or nothing. */
const above = (address: string, days: ReturnType<typeof gap>[], timezone = "Europe/Stockholm") => { open.url = new URL(address, "http://localhost"); return renderToStaticMarkup(createElement(GapNotice, { days, timezone })); };

describe("the notice about days on which something was not counted", () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z") }); });
  afterEach(() => { vi.useRealTimers(); });

  it("says it in a sentence, and takes no room when nothing is missing", () => {
    expect(above("/s1", [])).toBe("");
    const said = above("/s1", [gap("2026-12-03", 1_200, 4)]);
    expect(said).toContain("1,204 events from 3 December (UTC) were not taken in, so that day shows too little.");
    expect(said).toContain('role="status"');
    // Whoever chooses another period sees it come and go.
    expect(above("/s1?range=7d&versus=none", [gap("2026-12-03")])).toBe("");
    expect(above("/s1/events?range=custom&from=2026-12-01&to=2026-12-05", [gap("2026-12-03"), gap("2026-12-04")])).toContain("these days show too little");
  });

  it("goes by the days of the site", () => {
    const third = "/s1?range=custom&from=2026-12-03&to=2026-12-03&versus=none";
    expect(above(third, [gap("2026-12-02")], "Europe/Stockholm")).toContain("2 December"); expect(above(third, [gap("2026-12-02")], "America/New_York")).toBe("");
  });

  it("does not send anybody to look for a day that lies before the report", () => {
    const days = [gap("2026-12-12")];
    expect(above("/s1?range=7d", days)).toContain("so the period before shows too little."); expect(above("/s1?range=7d&versus=none", days)).toBe("");
    expect(above("/s1?range=7d&versus=year", [gap("2025-12-20")])).toContain("20 December 2025 (UTC) was not taken in, so the year before shows too little.");
    // Pages without a period before have nothing that shows too little then.
    for (const page of ["journeys", "sources?view=links&", "funnels/new", "funnels/1/edit"]) { const address = `/s1/${page}${page.includes("?") ? "" : "?"}range=7d`; expect(above(address, days), page).toBe(""); expect(above(address, [gap("2026-12-20")]), page).toContain("that day shows"); }
  });

  it("knows how far back the pages look that let nobody choose", () => {
    const seen = (page: string) => [0, 5, 20, 40, 100, 400].filter(ago => above(`/s1/${page}`, [gap(new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10))]));
    expect(seen("live")).toEqual([0]); expect(seen("accounts")).toEqual([0, 5, 20]); expect(seen("accounts/42")).toEqual([0, 5, 20, 40]);
    expect(seen("retention?period=day")).toEqual([0, 5]); expect(seen("retention")).toEqual([0, 5, 20, 40]); expect(seen("retention?period=month")).toEqual([0, 5, 20, 40, 100]);
    expect(seen("?range=all")).toEqual([0, 5, 20, 40, 100, 400]); expect(seen("retention?period=constructor")).toEqual(seen("retention"));
  });

  it("is quiet where nothing is counted, and where an alert says it itself", () => {
    for (const page of ["settings", "settings?tab=payments", "alerts", "alerts/1", "sources?view=rules", "sources?view=spend"]) expect(above(`/s1/${page}`, [gap("2026-12-22")]), page).toBe("");
    // An event can have any name, and `view` means something else on other pages.
    for (const page of ["events/settings", "events/new?range=7d", "revenue?view=rules"]) expect(above(`/s1/${page}`, [gap("2026-12-22"), gap("2026-12-12")]), page).toContain("2 events");
  });
});
