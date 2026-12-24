import type { BreakdownKey } from "./query/web.ts";

export interface CardTab { key: BreakdownKey; label: string }
export interface Card { name: string; title: string; empty: string; tabs: CardTab[]; map?: boolean }

const CARDS: Card[] = [
  { name: "where", title: "Where from", empty: "No visits in this period.", tabs: [{ key: "channel", label: "Channel" }, { key: "service", label: "Service" }, { key: "utm_campaign", label: "Campaign" }] },
  { name: "pages", title: "Pages", empty: "No page views in this period.", tabs: [{ key: "page", label: "Viewed" }, { key: "entry", label: "First" }, { key: "exit", label: "Last" }] },
  { name: "places", title: "Countries", empty: "No visits in this period.", tabs: [{ key: "country", label: "Country" }], map: true },
  { name: "devices", title: "Devices", empty: "No visits in this period.", tabs: [{ key: "device", label: "Type" }, { key: "browser", label: "Browser" }, { key: "os", label: "System" }] },
  { name: "did", title: "Events", empty: "No events in this period.", tabs: [{ key: "event", label: "Event" }] },
];
const PLACES: CardTab[] = [{ key: "region", label: "Region" }, { key: "city", label: "City" }];

/** The cards below the chart, with their tabs, on the overview and on a page that somebody shared. Regions and cities only where a file for places is there. */
export const cardsOf = (places: boolean): Card[] => CARDS.map(card => (places && card.name === "places" ? { ...card, title: "Places", tabs: [...card.tabs, ...PLACES] } : card));
