/** Campaign links: an address with tags that say where a visit came from. Used on the page and on the server. */
export const TAGS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
export type Tag = (typeof TAGS)[number];
export type Tags = Partial<Record<Tag, string | null>>;

/** What to write for the usual places, so that visits land in the right channel. */
export const PLACES: { value: string; label: string; source: string; medium: string }[] = [
  { value: "email", label: "Newsletter or email", source: "newsletter", medium: "email" },
  { value: "linkedin", label: "LinkedIn post", source: "linkedin", medium: "social" },
  { value: "instagram", label: "Instagram post or bio", source: "instagram", medium: "social" },
  { value: "facebook", label: "Facebook post", source: "facebook", medium: "social" },
  { value: "tiktok", label: "TikTok post or bio", source: "tiktok", medium: "social" },
  { value: "x", label: "X post", source: "x", medium: "social" },
  { value: "youtube", label: "YouTube description", source: "youtube", medium: "social" },
  { value: "google_ad", label: "Google ad", source: "google", medium: "cpc" },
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

/** Tags already in the address are replaced. Everything else in it stays. */
export function taggedUrl(address: string, tags: Tags): string {
  const text = address.trim();
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]*:\d/.test(text) ? text : `https://${text}`); } catch { throw new Error("Write the page as a full address, such as https://example.com/pricing."); }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".") && url.hostname !== "localhost") throw new Error("Write the page as a full address, such as https://example.com/pricing.");
  for (const tag of TAGS) { const value = tidyTag(tags[tag]); if (value) url.searchParams.set(tag, value); else url.searchParams.delete(tag); }
  return url.toString();
}
