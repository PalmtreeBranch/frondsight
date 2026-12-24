import { one } from "./core/db.ts";
import type { Site } from "./core/sites.ts";
import { tagOrigin } from "./domain/names.ts";
import { signals } from "./ingest/signals.ts";
import type { SetupState } from "./setup-steps.ts";
import { refusal } from "./usage/meter.ts";

/** Every question here is answered by an index or a small table, because the overview asks them each time it opens. */
export async function setupState(site: Pick<Site, "id" | "workspace_id">): Promise<SetupState> {
  const [state, refused, closed, tag] = await Promise.all([one<Omit<SetupState, "refused" | "stopped">>(`
    select exists (select 1 from frondsight.events where site_id = $1) as events, exists (select 1 from frondsight.sessions where site_id = $1) as visit, exists (select 1 from frondsight.accounts where site_id = $1) as account,
      exists (select 1 from frondsight.sources where site_id = $1 and last_ok_at is not null) or exists (select 1 from frondsight.api_keys where site_id = $1 and kind = 'write' and last_used_at is not null) as server,
      exists (select 1 from frondsight.events where site_id = $1 and revenue is not null) as paid, exists (select 1 from frondsight.subscriptions where site_id = $1) as recurring, exists (select 1 from frondsight.stripe_connections where site_id = $1) or exists (select 1 from frondsight.payment_connections where site_id = $1) as money, (select json_build_object('at', at, 'kind', kind) from frondsight.leads where site_id = $1 order by at desc limit 1) as lead,
      exists (select 1 from frondsight.funnels where site_id = $1) as funnel, exists (select 1 from frondsight.alert_rules where site_id = $1) as alert,
      exists (select 1 from frondsight.imports where site_id = $1 and ready) as past`, [site.id]), signals(site.id, "host"), refusal(site, "browser"), tagOrigin(site.id, "")]);
  return { ...state!, money: state!.money || state!.paid || state!.recurring, refused: refused.map(item => item.detail), ...(closed && { stopped: closed.text }), ...(tag && { tag }) };
}
