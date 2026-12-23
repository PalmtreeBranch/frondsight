/**
 * What a customer clicks at the ad platforms. The names of the buttons are those of December 2026. A message about something
 * that is missing names a step by its number, so the page has to show them with numbers.
 */
export const META_STEPS = [
  "At developers.facebook.com, register as a developer with your own Facebook account. That is needed once.",
  "At developers.facebook.com/apps/creation, make an app: give it a name, choose the use case Measure ad performance data with Marketing API and your business portfolio, and go on with Next to the end. Do not publish it.",
  "At business.facebook.com/settings, open Accounts, Ad accounts. The ad account has to stand here, in the same portfolio as the app. Adding it can move it into this portfolio for good, and it can only be in one.",
  "Open Users, System users, and add one with the name FrondSight and the role Employee. Only an admin can do this. If there is one already, use it. A business that has no system users brings in a file instead.",
  "Click this user, then Assign assets, your app, and Manage app. Reload the page. It now says Full control.",
  "Open Accounts, Ad accounts, the account, Add people, and give this user View performance and nothing else.",
  "Open System users, the user, Generate token. Choose the app, let it never expire, tick only ads_read, and copy the token.",
  "Paste the token here, and choose the ad accounts.",
] as const;
export const GOOGLE_STEPS = [
  "In Google Ads, open Tools, Bulk actions, Scripts. You need Standard or Admin access.",
  "Click the plus and New script, empty the field, and paste the script.",
  "Click Authorize, sign in, and tick every box that Google shows. With one missing, the script does not work.",
  "Click Preview. This sends the costs of the last 30 days, and Logs says how many campaigns it found.",
  "Save it. On the page Scripts, under Frequency, click the pencil and choose Daily.",
] as const;
export const MICROSOFT_STEPS = [
  "In Microsoft Advertising, open Tools, Bulk actions, Scripts, and choose Create script. For several accounts, first choose a manager account at the top.",
  "Empty the field, paste the script, and save it.",
  "Click Preview, and then Run script now. This sends the costs of the last 30 days.",
  "Choose Create schedule, and let it run daily.",
] as const;
/** What to do with the file of conversions, after the help pages of both. The conversions have to be there already, with the same names as in the file. */
export const CONVERSION_STEPS = {
  google: [
    "In Google Ads, open Goals, Conversions, Uploads, and click the plus.",
    "Under Source, choose Upload a file, then Choose file. The data in it is not hashed.",
    "Click Preview, which says what Google does not take and why, and then Apply. It takes one to two days until the reports there count them.",
  ],
  microsoft: [
    "In Microsoft Advertising, open Conversions, Offline uploads. A new goal can be used after two hours.",
    "On the tab Offline Conversions, choose Browse and the file, and then Upload and preview.",
    "It says what Microsoft does not take and why. Then choose Apply changes.",
  ],
} as const;
