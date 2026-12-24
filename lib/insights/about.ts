/** Two digits, because more would be a promise: 1,234 is about 1,200. */
export const about = (amount: number): number => { if (!(amount > 0)) return 0; const size = 10 ** (Math.floor(Math.log10(amount)) - 1); return Number((Math.round(amount / size) * size).toPrecision(2)); };
