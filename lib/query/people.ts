/**
 * How many visitors. Without consent a visitor has a new id every day, so over a month somebody who comes daily counts thirty
 * times. Of whoever signed in we know better: they count once, however many days they came. Somebody who reads first and signs in
 * later on the same day has one id for both visits, and is one visitor as well.
 *
 * `alias` is a table with one row for each visit, or for each event, with `visitor_id` and `user_id`.
 */
export const visitorsSql = (alias: string) => `(count(distinct ${alias}.visitor_id) - count(distinct ${alias}.visitor_id) filter (where ${alias}.user_id is not null) + count(distinct ${alias}.user_id))`;
