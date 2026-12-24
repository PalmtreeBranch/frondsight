/** The same account of a provider at another site of a workspace. Both sites then count all of its payments until somebody chooses, which is right for two views of one shop, and wrong for two products. */
import { sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { REACHES } from "../auth/rights.ts";
import type { Provider } from "./names.ts";

export interface Also { provider: Provider; id: string; name: string; /** Only some of its products count there. */ chose: boolean }
/** Only sites that this person may open are named, and nothing is said about the others. Stripe never says whose account it is, so there a payment that both sites have gives it away, or a product: from the first moment on, and also where each site counts products of its own. A product can have a number that somebody made up, and two accounts can make up the same one. */
export const alsoAt = ({ id, workspace_id }: Pick<Site, "id" | "workspace_id">, memberId: string): Promise<Also[]> => sql<Also>(
  `with near as (select s.id, s.name from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id and p.member_id = $3 where s.workspace_id = $2 and s.id <> $1 and s.closed_at is null and ${REACHES}),
     newest as (select e.dedupe_key from frondsight.events e where e.site_id = $1 and e.source = 'stripe' and e.revenue > 0 and e.dedupe_key is not null order by e.ts desc limit 5)
   select c.provider, s.id, s.name, c.chosen is not null as chose from frondsight.payment_connections here join frondsight.payment_connections c on c.provider = here.provider and c.counts ->> 'shop' = here.counts ->> 'shop' and c.test = here.test join near s on s.id = c.site_id where here.site_id = $1
   union all select 'stripe', s.id, s.name, c.chosen is not null from near s join frondsight.stripe_connections c on c.site_id = s.id join frondsight.stripe_connections here on here.site_id = $1
     where exists (select 1 from frondsight.events e where e.site_id = s.id and e.dedupe_key in (select dedupe_key from newest)) or (c.test = here.test and exists (select 1 from jsonb_object_keys(here.sold) product where starts_with(product, 'prod_') and c.sold ? product))
   order by 1, 3`, [id, workspace_id, memberId]);
