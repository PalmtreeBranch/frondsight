/** Two digits, because more would be a promise: 1,234 is about 1,200. */
export const about = (amount: number): number => { if (!(amount > 0)) return 0; const size = 10 ** (Math.floor(Math.log10(amount)) - 1); return Number((Math.round(amount / size) * size).toPrecision(2)); };

/** What people could bring together, and how many of them that is. Two from one account bring what the account brings, and not twice as much. */
export function together(people: { id: string; account: { id: string } | null; chance?: { couldBring: number | null } }[]): { people: number; worth: number } {
  const known = people.filter(({ chance }) => chance?.couldBring), each = new Map(known.map(({ id, account, chance }) => [account ? `account ${account.id}` : `visit ${id}`, chance!.couldBring!]));
  return { people: known.length, worth: about([...each.values()].reduce((sum, one) => sum + one, 0)) };
}
