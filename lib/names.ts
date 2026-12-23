/** How a subscription is right now. */
export const STATUS = { trial: "Trial", active: "Active", late: "Payment is late", paused: "Paused", ended: "Ended" } as const;

/** The first letters of a text, and never half of one at the end, because Postgres refuses the whole message that it stands in. */
export const startOf = (text: string, most: number): string => text.slice(0, most).replace(/[\ud800-\udbff]$/, "");
/** Nobody reads the whole of a long id. Its start tells one row from the next. */
export const shortId = (id: string): string => (id.length > 14 ? startOf(id, 8) : id);

/** What an account is called on screen: the property chosen in Settings, or the start of its id. Names are never collected. */
export function accountName(site: { account_label_prop: string | null }, id: string, props: Record<string, unknown> | null | undefined): string {
  const label = site.account_label_prop ? props?.[site.account_label_prop] : undefined;
  const short = shortId(id);
  return label !== undefined && label !== null && label !== "" ? `${label} (${short})` : short;
}
