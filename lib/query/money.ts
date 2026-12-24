/**
 * What a payment was for, and what of it counts when somebody looks without renewals. The one place that says so: the overview,
 * Sources, Revenue, funnels, files and reports all ask `moneyOf`.
 *
 * The provider says what most payments were for (`props.reason`, see `lib/payments/keep.ts`). Where nobody says it, the first
 * payment of somebody is a new one, and what a later one was for is not known. The browser reads this file as well.
 */
export const PAID_FOR = { new: "New", renewal: "Renewal", change: "Upgrade", other: "Other payment", back: "Refund" } as const;
export type PaidFor = keyof typeof PAID_FOR;
/** The parts of revenue, by the names that they have in the numbers of a report. Together they are all of it. */
export const REVENUE_PARTS = [{ key: "fresh", kind: "new", label: "New" }, { key: "renewed", kind: "renewal", label: "Renewals" }, { key: "changed", kind: "change", label: "Upgrades" }, { key: "other", kind: "other", label: "Other payments" }, { key: "refunds", kind: "back", label: "Refunds" }] as const satisfies { key: string; kind: PaidFor; label: string }[];

/** Those that somebody can list on their own, by the word in the address (`?for=`). */
export const LISTED = { new: { kind: "new", label: "New" }, renewals: { kind: "renewal", label: "Renewals" }, upgrades: { kind: "change", label: "Upgrades" }, other: { kind: "other", label: "Other payments" }, refunds: { kind: "back", label: "Refunds" } } as const satisfies Record<string, { kind: PaidFor; label: string }>;
export type Listed = keyof typeof LISTED;
export const isListed = (value: unknown): value is Listed => typeof value === "string" && Object.hasOwn(LISTED, value);

/** What a row is, from its `revenue`, its `reason`, its `ts` and `first_at`, the first time that this customer paid. */
export const kindSql = `case when revenue < 0 then 'back' when reason in ('new', 'renewal', 'change') then reason when ts = first_at then 'new' else 'other' end`;
/** Whether a row is a new payment or went back of one. A refund says what its payment said, or at least which one that was. When it says neither, it is one of the payment before it. */
export const newSql = `kind = 'new' or (kind = 'back' and coalesce(case when reason in ('new', 'renewal', 'change') then reason = 'new' end, of_new, who is not null and new_at = last_at))`;
/** The amount of a row of `money` (see `moneySql`) that counts: all of it, or without renewals only what was new, less what went back of that. */
export const moneyOf = (renewals: boolean, alias: string) => (renewals ? `${alias}.revenue` : `case when ${alias}.first then ${alias}.revenue else 0 end`);

/** How an address says it. It goes along from page to page, see `carry` in `lib/href.ts`. */
export const withRenewals = (query: { renewals?: string | string[] | null }): boolean => query.renewals !== "without";
export const WITHOUT = "Without renewals: only new payments count, less what went back of them.";
