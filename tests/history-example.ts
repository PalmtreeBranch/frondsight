/**
 * An export as Plausible writes it, made up for example.com: 1 to 5 November 2026, with four visits that FrondSight counted
 * itself from the 4th on. What it has to become was worked out by hand and by a second program, not by the code that is tested.
 */
export const FILES: Record<string, string> = {
  "imported_browsers_20261101_20261105.csv": `"date","browser","browser_version","visitors","visits","visit_duration","bounces","pageviews"
"2026-11-01","Chrome","142.0",2,2,95,1,3
"2026-11-01","Safari","26.1",1,1,0,1,1
"2026-11-01","Firefox","145.0",1,1,240,0,2
"2026-11-02","Chrome","142.0",1,2,61,1,3
"2026-11-02","Samsung Browser","28.0",1,1,0,1,1
"2026-11-02","Microsoft Edge","142.0",1,1,310,0,3
"2026-11-02","Firefox","145.0",1,1,0,1,1
"2026-11-03","Chrome","142.0",1,1,44,0,2
"2026-11-03","Safari","26.1",2,2,20,1,3
"2026-11-04","Chrome","142.0",1,1,120,0,2
"2026-11-04","Safari","26.1",1,1,0,1,1
"2026-11-05","Firefox","145.0",1,1,0,1,1
`,
  "imported_custom_events_20261101_20261105.csv": `"date","name","link_url","path","visitors","events"
"2026-11-01","Signup","","",1,1
"2026-11-01","engagement","","",4,6
"2026-11-02","Outbound Link: Click","https://one.example.net/","",1,1
"2026-11-02","Outbound Link: Click","https://two.example.net/a","",1,1
"2026-11-02","engagement","","",4,8
"2026-11-03","Signup","","",1,1
"2026-11-03","404","","/old",1,1
"2026-11-03","engagement","","",3,5
"2026-11-04","engagement","","",2,3
"2026-11-05","engagement","","",1,1
`,
  "imported_custom_props_20261101_20261105.csv": `"date","property","value","visitors","events"
"2026-11-02","url","https://one.example.net/",1,1
"2026-11-02","url","https://two.example.net/a",1,1
"2026-11-03","path","/old",1,1
`,
  "imported_devices_20261101_20261105.csv": `"date","device","visitors","visits","visit_duration","bounces","pageviews"
"2026-11-01","Desktop",2,2,335,0,4
"2026-11-01","Mobile",2,2,0,2,2
"2026-11-02","Desktop",2,3,61,2,4
"2026-11-02","Mobile",1,1,0,1,1
"2026-11-02","Laptop",1,1,310,0,3
"2026-11-03","Desktop",1,1,44,0,2
"2026-11-03","Tablet",1,1,0,1,1
"2026-11-03","Mobile",1,1,20,0,2
"2026-11-04","Desktop",1,1,120,0,2
"2026-11-04","Mobile",1,1,0,1,1
"2026-11-05","Desktop",1,1,0,1,1
`,
  "imported_entry_pages_20261101_20261105.csv": `"date","entry_page","visitors","entrances","visit_duration","bounces","pageviews"
"2026-11-01","/",2,2,95,1,3
"2026-11-01","/pricing",1,1,240,0,2
"2026-11-01","/pricing/",1,1,0,1,1
"2026-11-02","/blog/how-to-choose",1,1,0,1,1
"2026-11-02","/",2,2,371,0,5
"2026-11-02","/blog/how-to-choose/",1,1,0,1,1
"2026-11-02","/users/48213/settings",1,1,0,1,1
"2026-11-03","/",1,1,44,0,2
"2026-11-03","/users/51877/settings",1,1,0,1,1
"2026-11-03","/signup",1,1,20,0,2
"2026-11-04","/",2,2,120,1,3
"2026-11-05","/docs",1,1,0,1,1
`,
  "imported_exit_pages_20261101_20261105.csv": `"date","exit_page","visitors","visit_duration","exits","bounces","pageviews"
"2026-11-01","/pricing",1,95,1,0,2
"2026-11-01","/",1,0,1,1,1
"2026-11-01","/signup/",1,240,1,0,2
"2026-11-01","/pricing/",1,0,1,1,1
"2026-11-02","/blog/how-to-choose",1,0,1,1,1
"2026-11-02","/pricing",2,371,2,0,5
"2026-11-02","/blog/how-to-choose/",1,0,1,1,1
"2026-11-02","/users/48213/settings",1,0,1,1,1
"2026-11-03","/docs",1,44,1,0,2
"2026-11-03","/users/51877/settings",1,0,1,1,1
"2026-11-03","/thanks",1,20,1,0,2
"2026-11-04","/pricing",1,120,1,0,2
"2026-11-04","/",1,0,1,1,1
"2026-11-05","/docs",1,0,1,1,1
`,
  "imported_locations_20261101_20261105.csv": `"date","country","region","city","visitors","visits","visit_duration","bounces","pageviews"
"2026-11-01","SE","SE-AB",2673730,2,2,95,1,3
"2026-11-01","DE","DE-BE",2950159,1,1,240,0,2
"2026-11-01","NO","NO-03",3143244,1,1,0,1,1
"2026-11-02","SE","SE-AB",2673730,2,3,61,2,4
"2026-11-02","GB","GB-ENG",2643743,1,1,310,0,3
"2026-11-03","GB","GB-ENG",2643743,1,1,44,0,2
"2026-11-03","A1","",0,1,1,0,1,1
"2026-11-03","SE","SE-AB",2673730,1,1,20,0,2
"2026-11-04","SE","SE-AB",2673730,2,2,120,1,3
"2026-11-05","DE","DE-BE",2950159,1,1,0,1,1
`,
  "imported_operating_systems_20261101_20261105.csv": `"date","operating_system","operating_system_version","visitors","visits","visit_duration","bounces","pageviews"
"2026-11-01","Mac","10.15",1,1,95,0,2
"2026-11-01","iOS","26.1",1,1,0,1,1
"2026-11-01","Windows","11",1,1,240,0,2
"2026-11-01","Android","16",1,1,0,1,1
"2026-11-02","Mac","10.15",1,2,61,1,3
"2026-11-02","Android","15",1,1,0,1,1
"2026-11-02","Windows","11",1,1,310,0,3
"2026-11-02","GNU/Linux","",1,1,0,1,1
"2026-11-03","Mac","10.15",1,1,44,0,2
"2026-11-03","iPadOS","26.1",1,1,0,1,1
"2026-11-03","iOS","26.1",1,1,20,0,2
"2026-11-04","Mac","10.15",1,1,120,0,2
"2026-11-04","iOS","26.1",1,1,0,1,1
"2026-11-05","Windows","11",1,1,0,1,1
`,
  "imported_pages_20261101_20261105.csv": `"date","hostname","page","visits","visitors","pageviews","total_scroll_depth","total_scroll_depth_visits","total_time_on_page","total_time_on_page_visits"
"2026-11-01","example.com","/",2,2,2,120,2,60,2
"2026-11-01","example.com","/pricing",2,2,2,120,2,60,2
"2026-11-01","example.com","/signup/",1,1,1,60,1,30,1
"2026-11-01","example.com","/pricing/",1,1,1,60,1,30,1
"2026-11-02","example.com","/blog/how-to-choose",2,2,2,120,2,60,2
"2026-11-02","example.com","/",2,2,2,120,2,60,2
"2026-11-02","example.com","/pricing",2,2,2,120,2,60,2
"2026-11-02","example.com","/blog/how-to-choose/",1,1,1,60,1,30,1
"2026-11-02","example.com","/users/48213/settings",1,1,1,60,1,30,1
"2026-11-03","example.com","/",1,1,1,60,1,30,1
"2026-11-03","example.com","/docs",1,1,1,60,1,30,1
"2026-11-03","example.com","/users/51877/settings",1,1,1,60,1,30,1
"2026-11-03","example.com","/signup",1,1,1,60,1,30,1
"2026-11-03","example.com","/thanks",1,1,1,60,1,30,1
"2026-11-04","example.com","/",2,2,2,120,2,60,2
"2026-11-04","example.com","/pricing",1,1,1,60,1,30,1
"2026-11-05","example.com","/docs",1,1,1,60,1,30,1
`,
  "imported_sources_20261101_20261105.csv": `"date","source","referrer","utm_source","utm_medium","utm_campaign","utm_content","utm_term","pageviews","visitors","visits","visit_duration","bounces"
"2026-11-01","Google","google.com","","","","","",2,1,1,95,0
"2026-11-01","","","","","","","",1,1,1,0,1
"2026-11-01","Newsletter","mail.google.com","Newsletter","email","Spring Sale","top button","",2,1,1,240,0
"2026-11-01","Google","google.com","","(gclid)","","","",1,1,1,0,1
"2026-11-02","Google","google.com","","","","","",1,1,1,0,1
"2026-11-02","","","","","","","",2,1,1,61,0
"2026-11-02","Gmail","android-app://com.google.android.gm","","","","","",1,1,1,0,1
"2026-11-02","Hacker News","news.ycombinator.com/item","","","","","",3,1,1,310,0
"2026-11-02","producthunt","","","","","","",1,1,1,0,1
"2026-11-03","ChatGPT","chatgpt.com","","","","","",2,1,1,44,0
"2026-11-03","facebook","","facebook","paid_social","Retargeting Q4","","",1,1,1,0,1
"2026-11-03","checkout.stripe.com","checkout.stripe.com/c/pay","","","","","",2,1,1,20,0
"2026-11-04","Google","google.com","","","","","",2,1,1,120,0
"2026-11-04","","","","","","","",1,1,1,0,1
"2026-11-05","","","","","","","",1,1,1,0,1
`,
  "imported_visitors_20261101_20261105.csv": `"date","visitors","pageviews","bounces","visits","visit_duration"
"2026-11-01",4,6,2,4,335
"2026-11-02",4,8,3,5,371
"2026-11-03",3,5,1,3,64
"2026-11-04",2,3,1,2,120
"2026-11-05",1,1,1,1,0
`,
};

/** The rows of the 1st to the 3rd: day, kind, value, and visitors, visits, page views, bounces, seconds, events. */
export const ROWS: [string, string, string | null, ...number[]][] = [
  ["2026-11-01", "browser", "Chrome", 2, 2, 3, 1, 95, 0],
  ["2026-11-01", "browser", "Safari", 1, 1, 1, 1, 0, 0],
  ["2026-11-01", "browser", "Firefox", 1, 1, 2, 0, 240, 0],
  ["2026-11-02", "browser", "Chrome", 1, 2, 3, 1, 61, 0],
  ["2026-11-02", "browser", "Samsung Internet", 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "browser", "Edge", 1, 1, 3, 0, 310, 0],
  ["2026-11-02", "browser", "Firefox", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "browser", "Chrome", 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "browser", "Safari", 2, 2, 3, 1, 20, 0],
  ["2026-11-01", "event", "Signup", 1, 0, 0, 0, 0, 1],
  ["2026-11-02", "event", "outbound_link_clicked", 2, 0, 0, 0, 0, 2],
  ["2026-11-03", "event", "Signup", 1, 0, 0, 0, 0, 1],
  ["2026-11-03", "event", "404", 1, 0, 0, 0, 0, 1],
  ["2026-11-01", "device", "Desktop", 2, 2, 4, 0, 335, 0],
  ["2026-11-01", "device", "Mobile", 2, 2, 2, 2, 0, 0],
  ["2026-11-02", "device", "Desktop", 3, 4, 7, 2, 371, 0],
  ["2026-11-02", "device", "Mobile", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "device", "Desktop", 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "device", "Tablet", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "device", "Mobile", 1, 1, 2, 0, 20, 0],
  ["2026-11-01", "entry", "/", 2, 2, 3, 1, 95, 0],
  ["2026-11-01", "entry", "/pricing", 2, 2, 3, 1, 240, 0],
  ["2026-11-02", "entry", "/blog/how-to-choose", 2, 2, 2, 2, 0, 0],
  ["2026-11-02", "entry", "/", 2, 2, 5, 0, 371, 0],
  ["2026-11-02", "entry", "/users/:id/settings", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "entry", "/", 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "entry", "/users/:id/settings", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "entry", "/signup", 1, 1, 2, 0, 20, 0],
  ["2026-11-01", "exit", "/pricing", 2, 2, 3, 1, 95, 0],
  ["2026-11-01", "exit", "/", 1, 1, 1, 1, 0, 0],
  ["2026-11-01", "exit", "/signup", 1, 1, 2, 0, 240, 0],
  ["2026-11-02", "exit", "/blog/how-to-choose", 2, 2, 2, 2, 0, 0],
  ["2026-11-02", "exit", "/pricing", 2, 2, 5, 0, 371, 0],
  ["2026-11-02", "exit", "/users/:id/settings", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "exit", "/docs", 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "exit", "/users/:id/settings", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "exit", "/thanks", 1, 1, 2, 0, 20, 0],
  ["2026-11-01", "country", "SE", 2, 2, 3, 1, 95, 0],
  ["2026-11-01", "country", "DE", 1, 1, 2, 0, 240, 0],
  ["2026-11-01", "country", "NO", 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "country", "SE", 2, 3, 4, 2, 61, 0],
  ["2026-11-02", "country", "GB", 1, 1, 3, 0, 310, 0],
  ["2026-11-03", "country", "GB", 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "country", null, 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "country", "SE", 1, 1, 2, 0, 20, 0],
  ["2026-11-01", "os", "macOS", 1, 1, 2, 0, 95, 0],
  ["2026-11-01", "os", "iOS", 1, 1, 1, 1, 0, 0],
  ["2026-11-01", "os", "Windows", 1, 1, 2, 0, 240, 0],
  ["2026-11-01", "os", "Android", 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "os", "macOS", 1, 2, 3, 1, 61, 0],
  ["2026-11-02", "os", "Android", 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "os", "Windows", 1, 1, 3, 0, 310, 0],
  ["2026-11-02", "os", "Linux", 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "os", "macOS", 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "os", "iOS", 2, 2, 3, 1, 20, 0],
  ["2026-11-01", "page", "/", 2, 2, 2, 0, 0, 0],
  ["2026-11-01", "page", "/pricing", 3, 3, 3, 0, 0, 0],
  ["2026-11-01", "page", "/signup", 1, 1, 1, 0, 0, 0],
  ["2026-11-02", "page", "/blog/how-to-choose", 3, 3, 3, 0, 0, 0],
  ["2026-11-02", "page", "/", 2, 2, 2, 0, 0, 0],
  ["2026-11-02", "page", "/pricing", 2, 2, 2, 0, 0, 0],
  ["2026-11-02", "page", "/users/:id/settings", 1, 1, 1, 0, 0, 0],
  ["2026-11-03", "page", "/", 1, 1, 1, 0, 0, 0],
  ["2026-11-03", "page", "/docs", 1, 1, 1, 0, 0, 0],
  ["2026-11-03", "page", "/users/:id/settings", 1, 1, 1, 0, 0, 0],
  ["2026-11-03", "page", "/signup", 1, 1, 1, 0, 0, 0],
  ["2026-11-03", "page", "/thanks", 1, 1, 1, 0, 0, 0],
  ["2026-11-01", "all", null, 4, 4, 6, 2, 335, 0],
  ["2026-11-02", "all", null, 4, 5, 8, 3, 371, 0],
  ["2026-11-03", "all", null, 3, 3, 5, 1, 64, 0],
  ["2026-11-02", "country", null, 1, 1, 1, 1, 0, 0],
];
/** And the sources: day, channel, host, the five tags, and the same six counts. */
export const SOURCES: [string, string, ...(string | number | null)[]][] = [
  ["2026-11-01", "Organic search", "google.com", null, null, null, null, null, 1, 1, 2, 0, 95, 0],
  ["2026-11-01", "Direct", null, null, null, null, null, null, 1, 1, 1, 1, 0, 0],
  ["2026-11-01", "Email", "mail.google.com", "newsletter", "email", "spring-sale", "top-button", null, 1, 1, 2, 0, 240, 0],
  ["2026-11-01", "Paid search", "google.com", "google", null, null, null, null, 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "Organic search", "google.com", null, null, null, null, null, 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "Direct", null, null, null, null, null, null, 1, 1, 2, 0, 61, 0],
  ["2026-11-02", "Email", "com.google.android.gm", null, null, null, null, null, 1, 1, 1, 1, 0, 0],
  ["2026-11-02", "Organic social", "news.ycombinator.com", null, null, null, null, null, 1, 1, 3, 0, 310, 0],
  ["2026-11-02", "Other campaign", null, "producthunt", null, null, null, null, 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "AI assistants", "chatgpt.com", null, null, null, null, null, 1, 1, 2, 0, 44, 0],
  ["2026-11-03", "Paid social", null, "facebook", "paid_social", "retargeting-q4", null, null, 1, 1, 1, 1, 0, 0],
  ["2026-11-03", "Direct", null, null, null, null, null, null, 1, 1, 2, 0, 20, 0],
];

/** The visits that FrondSight counted itself. */
export const VISITS = [
  {"id": "00000000-0000-4000-8000-000000000001", "visitor": "v1", "started": "2026-11-04T08:00:00Z", "seconds": 120, "pages": ["/", "/pricing", "/signup"], "events": ["signup_completed"], "channel": "Organic search", "referrer_host": "google.com", "utm_source": null, "utm_medium": null, "utm_campaign": null, "country": "SE", "device": "Desktop", "browser": "Chrome", "os": "macOS"},
  {"id": "00000000-0000-4000-8000-000000000002", "visitor": "v2", "started": "2026-11-04T19:30:00Z", "seconds": 0, "pages": ["/"], "events": [], "channel": "Direct", "referrer_host": null, "utm_source": null, "utm_medium": null, "utm_campaign": null, "country": "SE", "device": "Mobile", "browser": "Safari", "os": "iOS"},
  {"id": "00000000-0000-4000-8000-000000000003", "visitor": "v3", "started": "2026-11-05T10:00:00Z", "seconds": 200, "pages": ["/pricing", "/docs"], "events": [], "channel": "Email", "referrer_host": "mail.google.com", "utm_source": "newsletter", "utm_medium": "email", "utm_campaign": "spring-sale", "country": "DE", "device": "Desktop", "browser": "Firefox", "os": "Windows"},
  {"id": "00000000-0000-4000-8000-000000000004", "visitor": "v4", "started": "2026-11-05T23:30:00Z", "seconds": 15, "pages": ["/", "/docs"], "events": [], "channel": "Direct", "referrer_host": null, "utm_source": null, "utm_medium": null, "utm_campaign": null, "country": null, "device": "Desktop", "browser": "Chrome", "os": "Linux"},
] as const;

/** What the figures from 1 to 5 November are with both together: visitors, visits, page views, the share that left at once, seconds, and how many visitors came with the import. */
export const CASES: Record<string, { filters: Record<string, string | string[]>; totals: Record<string, number>; lists: Record<string, { value: string; visitors: number; extra?: number; imported: number; total: number }[]>; series: number[][] }> = {
  none: { filters: {}, totals: {"visitors": 14, "visits": 15, "pageviews": 25, "bounceRate": 0.4666666666666667, "duration": 72.66666666666667, "imported": 11},
    series: [[4, 4, 6, 4], [4, 5, 8, 4], [3, 3, 5, 3], [2, 2, 4, 0], [1, 1, 2, 0]], lists: {
      channel: [{"value": "Direct", "visitors": 4, "imported": 3, "total": 14}, {"value": "Email", "visitors": 3, "imported": 2, "total": 14}, {"value": "Organic search", "visitors": 3, "imported": 2, "total": 14}, {"value": "AI assistants", "visitors": 1, "imported": 1, "total": 14}, {"value": "Organic social", "visitors": 1, "imported": 1, "total": 14}, {"value": "Other campaign", "visitors": 1, "imported": 1, "total": 14}, {"value": "Paid search", "visitors": 1, "imported": 1, "total": 14}, {"value": "Paid social", "visitors": 1, "imported": 1, "total": 14}],
      referrer: [{"value": "google.com", "visitors": 4, "imported": 3, "total": 14}, {"value": "mail.google.com", "visitors": 2, "imported": 1, "total": 14}, {"value": "chatgpt.com", "visitors": 1, "imported": 1, "total": 14}, {"value": "com.google.android.gm", "visitors": 1, "imported": 1, "total": 14}, {"value": "news.ycombinator.com", "visitors": 1, "imported": 1, "total": 14}],
      utm_source: [{"value": "newsletter", "visitors": 2, "imported": 1, "total": 14}, {"value": "facebook", "visitors": 1, "imported": 1, "total": 14}, {"value": "google", "visitors": 1, "imported": 1, "total": 14}, {"value": "producthunt", "visitors": 1, "imported": 1, "total": 14}],
      utm_campaign: [{"value": "spring-sale", "visitors": 2, "imported": 1, "total": 14}, {"value": "retargeting-q4", "visitors": 1, "imported": 1, "total": 14}],
      page: [{"value": "/", "visitors": 7, "extra": 7, "imported": 5, "total": 14}, {"value": "/pricing", "visitors": 7, "extra": 7, "imported": 5, "total": 14}, {"value": "/blog/how-to-choose", "visitors": 3, "extra": 3, "imported": 3, "total": 14}, {"value": "/signup", "visitors": 3, "extra": 3, "imported": 2, "total": 14}, {"value": "/docs", "visitors": 2, "extra": 2, "imported": 1, "total": 14}, {"value": "/users/:id/settings", "visitors": 2, "extra": 2, "imported": 2, "total": 14}, {"value": "/thanks", "visitors": 1, "extra": 1, "imported": 1, "total": 14}],
      entry: [{"value": "/", "visitors": 7, "imported": 5, "total": 14}, {"value": "/pricing", "visitors": 3, "imported": 2, "total": 14}, {"value": "/blog/how-to-choose", "visitors": 2, "imported": 2, "total": 14}, {"value": "/users/:id/settings", "visitors": 2, "imported": 2, "total": 14}, {"value": "/signup", "visitors": 1, "imported": 1, "total": 14}],
      exit: [{"value": "/pricing", "visitors": 4, "imported": 4, "total": 14}, {"value": "/", "visitors": 2, "imported": 1, "total": 14}, {"value": "/blog/how-to-choose", "visitors": 2, "imported": 2, "total": 14}, {"value": "/docs", "visitors": 2, "imported": 1, "total": 14}, {"value": "/signup", "visitors": 2, "imported": 1, "total": 14}, {"value": "/users/:id/settings", "visitors": 2, "imported": 2, "total": 14}, {"value": "/thanks", "visitors": 1, "imported": 1, "total": 14}],
      country: [{"value": "SE", "visitors": 7, "imported": 5, "total": 14}, {"value": "(none)", "visitors": 2, "imported": 2, "total": 14}, {"value": "DE", "visitors": 2, "imported": 1, "total": 14}, {"value": "GB", "visitors": 2, "imported": 2, "total": 14}, {"value": "NO", "visitors": 1, "imported": 1, "total": 14}],
      device: [{"value": "Desktop", "visitors": 8, "imported": 6, "total": 14}, {"value": "Mobile", "visitors": 5, "imported": 4, "total": 14}, {"value": "Tablet", "visitors": 1, "imported": 1, "total": 14}],
      browser: [{"value": "Chrome", "visitors": 5, "imported": 4, "total": 14}, {"value": "Safari", "visitors": 4, "imported": 3, "total": 14}, {"value": "Firefox", "visitors": 3, "imported": 2, "total": 14}, {"value": "Edge", "visitors": 1, "imported": 1, "total": 14}, {"value": "Samsung Internet", "visitors": 1, "imported": 1, "total": 14}],
      os: [{"value": "iOS", "visitors": 4, "imported": 3, "total": 14}, {"value": "macOS", "visitors": 4, "imported": 3, "total": 14}, {"value": "Windows", "visitors": 3, "imported": 2, "total": 14}, {"value": "Android", "visitors": 2, "imported": 2, "total": 14}, {"value": "Linux", "visitors": 1, "imported": 1, "total": 14}],
      event: [{"value": "Signup", "visitors": 2, "extra": 2, "imported": 2, "total": 14}, {"value": "outbound_link_clicked", "visitors": 2, "extra": 2, "imported": 2, "total": 14}, {"value": "404", "visitors": 1, "extra": 1, "imported": 1, "total": 14}, {"value": "signup_completed", "visitors": 1, "extra": 1, "imported": 0, "total": 14}],
    } },
  notDirect: { filters: {"channel.not": "Direct"}, totals: {"visitors": 11, "visits": 11, "pageviews": 19, "bounceRate": 0.45454545454545453, "duration": 91.72727272727273, "imported": 9},
    series: [[3, 3, 5, 3], [4, 4, 6, 4], [2, 2, 3, 2], [1, 1, 3, 0], [1, 1, 2, 0]], lists: {
      channel: [{"value": "Email", "visitors": 3, "imported": 2, "total": 11}, {"value": "Organic search", "visitors": 3, "imported": 2, "total": 11}, {"value": "AI assistants", "visitors": 1, "imported": 1, "total": 11}, {"value": "Organic social", "visitors": 1, "imported": 1, "total": 11}, {"value": "Other campaign", "visitors": 1, "imported": 1, "total": 11}, {"value": "Paid search", "visitors": 1, "imported": 1, "total": 11}, {"value": "Paid social", "visitors": 1, "imported": 1, "total": 11}],
      referrer: [{"value": "google.com", "visitors": 4, "imported": 3, "total": 11}, {"value": "mail.google.com", "visitors": 2, "imported": 1, "total": 11}, {"value": "chatgpt.com", "visitors": 1, "imported": 1, "total": 11}, {"value": "com.google.android.gm", "visitors": 1, "imported": 1, "total": 11}, {"value": "news.ycombinator.com", "visitors": 1, "imported": 1, "total": 11}],
      utm_source: [{"value": "newsletter", "visitors": 2, "imported": 1, "total": 11}, {"value": "facebook", "visitors": 1, "imported": 1, "total": 11}, {"value": "google", "visitors": 1, "imported": 1, "total": 11}, {"value": "producthunt", "visitors": 1, "imported": 1, "total": 11}],
    } },
  google: { filters: {"referrer.has": "google"}, totals: {"visitors": 7, "visits": 7, "pageviews": 12, "bounceRate": 0.42857142857142855, "duration": 93.57142857142857, "imported": 5},
    series: [[3, 3, 5, 3], [2, 2, 2, 2], [0, 0, 0, 0], [1, 1, 3, 0], [1, 1, 2, 0]], lists: {
      referrer: [{"value": "google.com", "visitors": 4, "imported": 3, "total": 7}, {"value": "mail.google.com", "visitors": 2, "imported": 1, "total": 7}, {"value": "com.google.android.gm", "visitors": 1, "imported": 1, "total": 7}],
      channel: [{"value": "Email", "visitors": 3, "imported": 2, "total": 7}, {"value": "Organic search", "visitors": 3, "imported": 2, "total": 7}, {"value": "Paid search", "visitors": 1, "imported": 1, "total": 7}],
    } },
  email: { filters: {"channel": "Email"}, totals: {"visitors": 3, "visits": 3, "pageviews": 5, "bounceRate": 0.3333333333333333, "duration": 146.66666666666666, "imported": 2},
    series: [[1, 1, 2, 1], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0], [1, 1, 2, 0]], lists: {
      channel: [{"value": "Email", "visitors": 3, "imported": 2, "total": 3}],
      utm_campaign: [{"value": "spring-sale", "visitors": 2, "imported": 1, "total": 3}],
      page: [{"value": "/docs", "visitors": 1, "extra": 1, "imported": 0, "total": 1}, {"value": "/pricing", "visitors": 1, "extra": 1, "imported": 0, "total": 1}],
    } },
  campaign: { filters: {"utm_campaign": "spring-sale"}, totals: {"visitors": 2, "visits": 2, "pageviews": 4, "bounceRate": 0, "duration": 220, "imported": 1},
    series: [[1, 1, 2, 1], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [1, 1, 2, 0]], lists: {
      utm_campaign: [{"value": "spring-sale", "visitors": 2, "imported": 1, "total": 2}],
    } },
  sweden: { filters: {"country": "SE"}, totals: {"visitors": 7, "visits": 8, "pageviews": 13, "bounceRate": 0.5, "duration": 37, "imported": 5},
    series: [[2, 2, 3, 2], [2, 3, 4, 2], [1, 1, 2, 1], [2, 2, 4, 0], [0, 0, 0, 0]], lists: {
      country: [{"value": "SE", "visitors": 7, "imported": 5, "total": 7}],
      device: [{"value": "Desktop", "visitors": 1, "imported": 0, "total": 2}, {"value": "Mobile", "visitors": 1, "imported": 0, "total": 2}],
    } },
  unknown: { filters: {"country": "(none)"}, totals: {"visitors": 2, "visits": 2, "pageviews": 2, "bounceRate": 1, "duration": 0, "imported": 2},
    series: [[0, 0, 0, 0], [1, 1, 1, 1], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]], lists: {
      country: [{"value": "(none)", "visitors": 2, "imported": 2, "total": 2}],
    } },
  pricing: { filters: {"entry": "/pricing"}, totals: {"visitors": 3, "visits": 3, "pageviews": 5, "bounceRate": 0.3333333333333333, "duration": 146.66666666666666, "imported": 2},
    series: [[2, 2, 3, 2], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [1, 1, 2, 0]], lists: {
      entry: [{"value": "/pricing", "visitors": 3, "imported": 2, "total": 3}],
      page: [{"value": "/docs", "visitors": 1, "extra": 1, "imported": 0, "total": 1}, {"value": "/pricing", "visitors": 1, "extra": 1, "imported": 0, "total": 1}],
    } },
  desktopSweden: { filters: {"device": "Desktop", "country": "SE"}, totals: {"visitors": 1, "visits": 1, "pageviews": 3, "bounceRate": 0, "duration": 120, "imported": 0},
    series: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [1, 1, 3, 0], [0, 0, 0, 0]], lists: {
      device: [{"value": "Desktop", "visitors": 1, "imported": 0, "total": 1}],
      country: [{"value": "SE", "visitors": 1, "imported": 0, "total": 1}],
      channel: [{"value": "Organic search", "visitors": 1, "imported": 0, "total": 1}],
    } },
  page: { filters: {"page": "/pricing"}, totals: {"visitors": 2, "visits": 2, "pageviews": 5, "bounceRate": 0, "duration": 160, "imported": 0},
    series: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [1, 1, 3, 0], [1, 1, 2, 0]], lists: {
      page: [{"value": "/pricing", "visitors": 2, "extra": 2, "imported": 0, "total": 2}, {"value": "/", "visitors": 1, "extra": 1, "imported": 0, "total": 2}, {"value": "/docs", "visitors": 1, "extra": 1, "imported": 0, "total": 2}, {"value": "/signup", "visitors": 1, "extra": 1, "imported": 0, "total": 2}],
      entry: [{"value": "/", "visitors": 1, "imported": 0, "total": 2}, {"value": "/pricing", "visitors": 1, "imported": 0, "total": 2}],
    } },
};
export const BY_WEEK = [{"at": "2026-10-26T00:00", "visitors": 4, "visits": 4, "pageviews": 6, "bounceRate": 0.5, "duration": 83.75, "imported": 4}, {"at": "2026-11-02T00:00", "visitors": 10, "visits": 11, "pageviews": 19, "bounceRate": 0.45454545454545453, "duration": 68.63636363636364, "imported": 7}];
export const FROM_NOON_TO_NOON = {"visitors": 4, "visits": 5, "pageviews": 8, "bounceRate": 0.6, "duration": 74.2, "imported": 4};
