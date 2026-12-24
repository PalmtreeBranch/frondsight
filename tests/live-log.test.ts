import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.mock("next/navigation", async real => ({ ...(await real<object>()), useSearchParams: () => new URLSearchParams() }));
import { Log } from "../components/live/log.tsx";
import { EventTitles } from "../components/app/event-titles.tsx";
import type { LiveEvent } from "../lib/query/live.ts";

const at = "2026-12-24T17:00:00.000Z", event = (id: number, more: Partial<LiveEvent> = {}): LiveEvent => ({ id, ts: "2026-12-24T16:00:00.000Z", name: "import_done", source: "browser", path: "/", country: "IS", device: "Desktop", visit: "v", who: "Red fox", account: null, props: {}, ...more });
const shown = (events: LiveEvent[], since?: string, more = {}) => renderToString(createElement(EventTitles, { titles: { import_done: "First <import>" }, children: createElement(Log, { siteId: "s1", events, at, since, timezone: "UTC", one: false, kind: "all", onKind() {}, onPick() {}, ...more }) }))
  .replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

it("says how far back it looked, with events and without", () => {
  expect(shown([], "2026-12-24T15:03:00.000Z")).toContain("since 15:03. With filters it looks at the latest visits only."); expect(shown([event(1)], "2026-12-24T15:03:00.000Z")).toContain("With filters it looks at the latest visits only, here back to 15:03.");
  expect(shown([event(1)], "2026-12-23T18:00:00.000Z")).toMatch(/back to .*23.*18:00/); expect(shown([])).toContain("in the last 24 hours."); expect(shown([event(1)])).not.toContain("latest visits only");
  // Those of another kind are still on their way.
  expect(shown([event(1)], "2026-12-24T15:03:00.000Z", { old: true })).not.toMatch(/latest visits only|First/);
});

it("calls an event as the team does", () => { expect(shown([event(1), event(2, { name: "export_done" })])).toMatch(/First &lt;import&gt;[^]*Export done/); });
