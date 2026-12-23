/**
 * Written by the script that takes the pictures, from the app itself with the made-up data of its demo. A name of a file ends
 * with a part of its hash, so a browser can keep the file for a year. Sizes are in pixels of the file.
 */
export const pictures = {
  sources: { width: 2194, height: 1440, light: "3d7554aa", dark: "678abdd7" },
  channels: { width: 1506, height: 950, light: "5db3b4b5", dark: "1333c1e2" },
  funnel: { width: 1452, height: 744, light: "e90a4f83", dark: "46420adc" },
  sums: { width: 652, height: 662, light: "927454bd", dark: "5f87efc5" },
  changes: { width: 1364, height: 656, light: "9f6a7ab2", dark: "9698931f" },
  "channels-phone": { width: 843, height: 1425, light: "a2ab1c5a", dark: "45a2ea71" },
  "funnel-phone": { width: 1044, height: 1365, light: "7c8c497d", dark: "60ffda2e" },
  instead: { width: 1044, height: 762, light: "b17d6d18", dark: "13afb700" },
  "changes-phone": { width: 945, height: 960, light: "4bbb18fa", dark: "fa74643a" },
};
/** What a chat or a social network shows next to a link. */
export const link = { file: "link.5f1714de.png", width: 1200, height: 630 };

/** How one customer of the demo came, as the page of the account tells it. */
export const way: { day: number; title: string; detail?: string }[] = [
  { day: 1, title: "Paid search", detail: "Campaign bookings, /features/calls" },
  { day: 8, title: "Direct", detail: "/pricing" },
  { day: 8, title: "Signed up" },
  { day: 25, title: "First payment", detail: "EUR 49" },
];
/** What an alert says when one account of the demo goes quiet. */
export const alert = {
  subject: "Gone quiet: 1 account",
  intro: "No activity for 7 days.",
  lines: ["Business (649084b6), since 13 Dec, 09:13"],
};
/** The message of one Monday, without what it says about alerts. */
export const monday = {
  intro: "What happened last week, Monday to Sunday.",
  lines: [
    "15 new accounts, 13 the week before",
    "78 active accounts, 79 the week before",
    "688 visitors, 700 the week before",
    "17 leads, 16 the week before. Most came from Paid social (6)",
    "EUR 1,391 in revenue, EUR 2,598 the week before. Most came from Organic search (EUR 717)",
    "EUR 5,772 in recurring revenue a month, EUR 187 more than a week earlier. 4 new",
    "Signup to first real call: 6 of 15 finished. 5 have not reached \"Website imported\"",
  ],
};
