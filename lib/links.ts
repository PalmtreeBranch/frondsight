/** Campaign links: an address with tags that say where a visit came from. Used on the page and on the server. */
export const TAGS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
export type Tag = (typeof TAGS)[number];
export type Tags = Partial<Record<Tag, string | null>>;

/**
 * What ad platforms add to a link by themselves. Only the name of a mark is read here, because its value stands for one single
 * click. lib/ingest/visit.ts keeps some of those values, for visitors who agreed. Google leaves gclid out on iPhones and sends the
 * others instead. TikTok, X, LinkedIn, Reddit and Snapchat mark their ads. Facebook and Pinterest mark ordinary posts as well, so
 * theirs says "social" and nothing about money.
 */
export const MARKS: Record<string, { channel: "Paid search" | "Paid social" | "Organic social"; source: string | null }> = {
  gclid: { channel: "Paid search", source: "google" }, gbraid: { channel: "Paid search", source: "google" }, wbraid: { channel: "Paid search", source: "google" }, gad_source: { channel: "Paid search", source: "google" },
  msclkid: { channel: "Paid search", source: "bing" }, yclid: { channel: "Paid search", source: "yandex" },
  ttclid: { channel: "Paid social", source: "tiktok" }, twclid: { channel: "Paid social", source: "x" }, li_fat_id: { channel: "Paid social", source: "linkedin" }, rdt_cid: { channel: "Paid social", source: "reddit" }, sccid: { channel: "Paid social", source: "snapchat" },
  fbclid: { channel: "Organic social", source: null }, epik: { channel: "Organic social", source: null },
};
/** Snapchat writes its mark with capitals. */
export const markOf = (name: unknown): string | null => { const mark = typeof name === "string" ? name.toLowerCase() : ""; return Object.hasOwn(MARKS, mark) ? mark : null; };

/** What to write for the usual places, so that visits land in the right channel. */
export const PLACES: { value: string; label: string; source: string; medium: string }[] = [
  { value: "email", label: "Newsletter or email", source: "newsletter", medium: "email" },
  { value: "linkedin", label: "LinkedIn post", source: "linkedin", medium: "social" },
  { value: "instagram", label: "Instagram post or bio", source: "instagram", medium: "social" },
  { value: "facebook", label: "Facebook post", source: "facebook", medium: "social" },
  { value: "tiktok", label: "TikTok post or bio", source: "tiktok", medium: "social" },
  { value: "x", label: "X post", source: "x", medium: "social" },
  { value: "x_profile", label: "X profile", source: "x", medium: "social" },
  { value: "reddit", label: "Reddit post", source: "reddit", medium: "social" },
  { value: "youtube", label: "YouTube description", source: "youtube", medium: "social" },
  { value: "google_ad", label: "Google ad", source: "google", medium: "cpc" },
  { value: "microsoft_ad", label: "Microsoft ad", source: "bing", medium: "cpc" },
  { value: "meta_ad", label: "Facebook or Instagram ad", source: "facebook", medium: "paid_social" },
  { value: "linkedin_ad", label: "LinkedIn ad", source: "linkedin", medium: "paid_social" },
  { value: "tiktok_ad", label: "TikTok ad", source: "tiktok", medium: "paid_social" },
  { value: "partner", label: "Partner or affiliate", source: "", medium: "partner" },
  { value: "podcast", label: "Podcast or sponsorship", source: "", medium: "sponsor" },
  { value: "print", label: "Flyer, poster or QR code", source: "flyer", medium: "print" },
  { value: "other", label: "Somewhere else", source: "", medium: "" },
];

/** Lower case with dashes, so "Spring Sale" and "spring-sale" never become two campaigns. */
export const tidyTag = (value: unknown): string => (typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, "-") : "");

/** Tags already in the address are replaced, and marks of an ad click are left out. Everything else in it stays. */
export function taggedUrl(address: string, tags: Tags): string {
  const text = address.trim();
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]*:\d/.test(text) ? text : `https://${text}`); } catch { throw new Error("Write the page as a full address, such as https://example.com/pricing."); }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".") && url.hostname !== "localhost") throw new Error("Write the page as a full address, such as https://example.com/pricing.");
  // An address copied after a click on an ad still carries the marks of that click, and everybody else would count as an ad too.
  for (const key of [...url.searchParams.keys()]) if (markOf(key) || key.startsWith("gad_") || key === "utm_id") url.searchParams.delete(key);
  for (const tag of TAGS) { const value = tidyTag(tags[tag]); if (value) url.searchParams.set(tag, value); else url.searchParams.delete(tag); }
  return url.toString();
}
