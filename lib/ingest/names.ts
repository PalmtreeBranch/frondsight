/**
 * The one list of names that the script, its tag and its messages are made of. The guides are held against it by a test, and
 * whoever sends messages in another way, such as a package for npm or an app, takes the names from here.
 */

/** Attributes of the tag that loads the script, without the "data-" in front. */
export const TAG = ["site", "api", "track", "payments", "hash", "auto", "local", "consent", "hosts", "frames", "click-ids", "debug"] as const;
/** What `data-track` counts by itself. A part of a page needs no word here, because its mark is enough. `seen` is understood, and only fetches the code for it sooner. */
export const TRACKS = ["leads", "outbound", "downloads", "forms"] as const;
/** Attributes for any other element of a page. The one that ends in a dash goes on with the name of a detail. */
export const MARKED = ["data-frondsight-event", "data-frondsight-lead", "data-frondsight-seen", "data-frondsight-seen-share", "data-frondsight-seen-after", "data-frondsight-pay", "data-frondsight-prop-"] as const;
/** The marks of DataFast that /f-moved.js reads as they stand. What is added to the first two with a dash is a detail. */
export const MOVED = ["data-fast-goal", "data-fast-scroll", "data-fast-scroll-threshold", "data-fast-scroll-delay"] as const;
/** What the code of a page can say, such as frondsight("track", "report_exported"). */
export const CALLS = ["track", "lead", "identify", "reset", "page", "consent", "ignore", "count", "ignored", "link", "pay"] as const;

/**
 * Names that a message can have and no event: a page view, who is signed in, that they signed out, and that the page is still
 * open. Anything else that begins with $ is turned away, so that a new one never becomes an event on an older server.
 */
export const COMMANDS = ["$pageview", "$identify", "$reset", "$ping"] as const;

/** The marks of ads whose ids can be kept, because Google and Microsoft take a file with them. That of Meta is never among them. */
export const CLICK_IDS = ["gclid", "gbraid", "wbraid", "msclkid"] as const;

/**
 * With this status the server asks for a message once more, as soon as somebody really looks at the page. A status and no header,
 * because a site that passes the visits on by itself may hand back nothing else.
 */
export const AGAIN = 205;

/** A message of the script. The short names keep it small. */
export interface BrowserHit {
  s?: string; n?: string; u?: string; r?: string; p?: unknown; up?: unknown; uid?: unknown; aid?: unknown; vid?: unknown; vn?: number; k?: string; end?: number; g?: number; tz?: string; w?: number;
  us?: string; um?: string; uc?: string; ut?: string; ux?: string; ci?: string; ui?: string; ids?: unknown;
  ago?: unknown; yes?: number; co?: unknown;
}
export const FIELDS: Record<keyof BrowserHit, string> = {
  s: "The id of the site.",
  n: "The name of the event, or one of the commands.",
  u: "The address of the page, without what stands behind a question mark. An app says its name and that of the screen: app://com.example.shop/pricing.",
  r: "The site that linked here, as far as the browser says it.",
  p: "Properties of the event. With $identify those of the account.",
  up: "With $identify, properties of the user.",
  uid: "The id of the user who is signed in.",
  aid: "The id of their account.",
  vid: "The id that the visitor agreed to keep. An app always sends one, and says with yes whether they agreed.",
  vn: "1 on the page where they just agreed: the visit goes over to the new id. 2 on one message, when the id came from another domain after the page had been counted: that page goes over to it.",
  k: "A name for this message, so it counts once however often it arrives. That of a page view is the name of the visit.",
  end: "1 on a page view before which the page said reset. Later than that, $reset comes on its own, with the ids of the one who was signed in when the page still knows them.",
  g: "2 from the moment when the page was in view for a second or was touched. 1 on a message from before that goes out once more then.",
  tz: "The time zone of the browser, for the country.",
  w: "The width of the window, to tell a tablet from a computer.",
  us: "utm_source.", um: "utm_medium.", uc: "utm_campaign.", ut: "utm_content.", ux: "utm_term.",
  ci: "The name of the mark that an ad platform put on the link, never what it says.",
  ui: "The number of the campaign.",
  ids: "What the marks of an ad say, by their names, and only from a visitor who agreed: with the page they arrived on, or with the message in which they agree there. It is kept when the site is set to it.",
  ago: "Only from an app: how many milliseconds ago it happened, 48 hours at most, because a phone is often without a network.",
  co: "The number of the checkout, on the page that a buyer comes back to. The name that it has in the address may stand before it, as in checkout_id=...",
  yes: "Only from an app: 1 when the visitor agreed to be recognised. Without it, vid is an id that the app keeps in memory and makes anew at every start.",
};
