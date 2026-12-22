/**
 * Where ads are bought. A platform fills in the words between the brackets when somebody clicks, so one line names every ad.
 * `costs` says how to get a file with what was paid.
 */
export interface AdPlatform { value: string; label: string; source: string; channel: "Paid search" | "Paid social"; place: string; line: string; where: string; costs: string }

export const AD_PLATFORMS: AdPlatform[] = [
  { value: "google", label: "Google Ads", source: "google", channel: "Paid search", place: "google_ad", line: "utm_source=google&utm_medium=cpc&utm_id={campaignid}&utm_content={creative}&utm_term={keyword}",
    where: "Open Admin, Account settings, Tracking template, and paste this in the field Final URL suffix. It covers every ad in the account, new ones too. Ads and their campaigns are recognised without it. The line adds the ad and the keyword.",
    costs: "Open Campaigns, split the table by day under Segment, add the column Campaign ID, and download it as CSV." },
  { value: "microsoft", label: "Microsoft Advertising", source: "bing", channel: "Paid search", place: "microsoft_ad", line: "utm_source=bing&utm_medium=cpc&utm_id={CampaignID}&utm_content={AdID}&utm_term={keyword}",
    where: "Paste this in the field Final URL suffix, for the whole account or for one campaign. Then every ad says which campaign, ad and keyword it was.",
    costs: "Under Reports, make a campaign performance report per day with the campaign name, the campaign ID and the spend, and download it as CSV." },
  { value: "meta", label: "Meta (Facebook, Instagram)", source: "facebook", channel: "Paid social", place: "meta_ad", line: "utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_id={{campaign.id}}&utm_content={{ad.name}}",
    where: "In each ad, scroll down to Tracking and paste this in the field URL parameters. Meta then fills in the campaign and the ad.",
    costs: "In Ads Manager, break the report down by day, add the campaign ID and the amount spent, and export it as CSV." },
  { value: "linkedin", label: "LinkedIn", source: "linkedin", channel: "Paid social", place: "linkedin_ad", line: "utm_source=linkedin&utm_medium=paid_social&utm_campaign={{CAMPAIGN_NAME}}&utm_id={{CAMPAIGN_ID}}",
    where: "In Campaign Manager, paste this as URL tracking parameters, for the whole account or for one campaign. LinkedIn then fills in the campaign.",
    costs: "In Campaign Manager, choose Export and the daily breakdown, with the campaign name, the campaign ID and the amount spent." },
  { value: "tiktok", label: "TikTok", source: "tiktok", channel: "Paid social", place: "tiktok_ad", line: "utm_source=tiktok&utm_medium=paid&utm_campaign=__CAMPAIGN_NAME__&utm_id=__CAMPAIGN_ID__&utm_content=__CID_NAME__",
    where: "TikTok adds the source and the campaign to new ads by itself, under Auto-attach. If that is switched off, add this to the address in the ad.",
    costs: "In Ads Manager, export the campaigns per day with the campaign ID and the cost." },
];
