import { DEMO } from "./open.ts";

/** Where a guest sees at once what this is for: what a campaign brought, who needs a call, and what a month was worth. */
export const DEMO_WAYS: { label: string; href: string }[] = [
  { label: "what each channel and campaign brought", href: `/${DEMO}/sources` },
  { label: "who got stuck this week", href: `/${DEMO}/alerts` },
  { label: "what the month was worth", href: `/${DEMO}/revenue` },
];
