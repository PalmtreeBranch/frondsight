/** What an account is called on screen: the property chosen in Settings, or the start of its id. Names are never collected. */
export function accountName(site: { account_label_prop: string | null }, id: string, props: Record<string, unknown> | null | undefined): string {
  const label = site.account_label_prop ? props?.[site.account_label_prop] : undefined;
  const short = id.length > 14 ? id.slice(0, 8) : id;
  return label !== undefined && label !== null && label !== "" ? `${label} (${short})` : short;
}
