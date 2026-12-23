/** How a subscription is right now. */
export const STATUS = { trial: "Trial", active: "Active", late: "Payment is late", paused: "Paused", ended: "Ended" } as const;

/** Nobody reads the whole of a long id. Its start tells one row from the next. */
export const shortId = (id: string): string => (id.length > 14 ? id.slice(0, 8) : id);

/** What an account is called on screen: the property chosen in Settings, or the start of its id. Names are never collected. */
export function accountName(site: { account_label_prop: string | null }, id: string, props: Record<string, unknown> | null | undefined): string {
  const label = site.account_label_prop ? props?.[site.account_label_prop] : undefined;
  const short = shortId(id);
  return label !== undefined && label !== null && label !== "" ? `${label} (${short})` : short;
}
