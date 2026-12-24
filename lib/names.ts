/** How a subscription is right now. */
export const STATUS = { trial: "Trial", active: "Active", late: "Payment is late", paused: "Paused", ended: "Ended" } as const;

/** The first letters of a text, and never half of one at the end, because Postgres refuses the whole message that it stands in. */
export const startOf = (text: string, most: number): string => text.slice(0, most).replace(/[\ud800-\udbff]$/, "");
/** Nobody reads the whole of a long id. The start of what comes after its mark tells one row from the next: "polar:3f2a91bc", "cus_NffrFeUf", "auth0|64f1c2a9". */
export function shortId(id: string): string {
  if (id.length <= 14) return id;
  const mark = /^(?:(?:[a-z]{2,8}[:_]){1,2}|[a-z][a-z0-9-]{1,14}\|)/i.exec(id)?.[0] ?? "", rest = id.slice(mark.length);
  // The numbers of a shop go up one by one, so only their end tells them apart.
  return mark + (mark && /^\d{1,14}$/.test(rest) ? rest : startOf(rest, 8));
}

/** What an account is called on screen: the property chosen in Settings, or the start of its id. Names are never collected. */
export function accountName(site: { account_label_prop: string | null }, id: string, props: Record<string, unknown> | null | undefined): string {
  const label = site.account_label_prop ? props?.[site.account_label_prop] : undefined;
  const short = shortId(id);
  return label !== undefined && label !== null && label !== "" ? `${label} (${short})` : short;
}
