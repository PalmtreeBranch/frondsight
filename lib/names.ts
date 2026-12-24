/** How a subscription is right now. */
export const STATUS = { trial: "Trial", active: "Active", late: "Payment is late", paused: "Paused", ended: "Ended" } as const;

/** The first letters of a text, and never half of one at the end, because Postgres refuses the whole message that it stands in. */
export const startOf = (text: string, most: number): string => text.slice(0, most).replace(/[\ud800-\udbff]$/, "");
/**
 * Nobody reads the whole of a long id. Its start tells one row from the next. Not so where it begins with a word, as in
 * user_2pXkQ and org_2pXkR: what follows there is often the time at which it was made, the same for everybody of one month, and the end differs.
 */
export const shortId = (id: string): string => { const word = /^[a-z][a-z0-9]{1,9}[_|:]/i.exec(id)?.[0]; return id.length <= 14 ? id : word ? `${word}…${id.slice(-6).replace(/^[\udc00-\udfff]/, "")}` : startOf(id, 8); };

/** What an account is called on screen: the property chosen in Settings, or the start of its id. Names are never collected. */
export function accountName(site: { account_label_prop: string | null }, id: string, props: Record<string, unknown> | null | undefined): string {
  const label = site.account_label_prop ? props?.[site.account_label_prop] : undefined;
  const short = shortId(id);
  return label !== undefined && label !== null && label !== "" ? `${label} (${short})` : short;
}
