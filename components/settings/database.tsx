import { NoDatabase, SourceBuilder } from "@/components/app/source-builder";
import { AnotherSource, SourceCard, type SourceRow } from "@/components/app/source-card";
import { Section, ui } from "@/components/app/ui";
import type { Insider } from "@/lib/auth/rights.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { ago, dateTime } from "@/lib/format.ts";
import { sourceNames } from "@/lib/sync/connection.ts";
import { listSources, sourceStatus } from "@/lib/sync/run.ts";

/** The tab Database in the settings of a site. Only admins get here. */
export async function DatabaseSettings({ site }: { site: Site; member: Insider }) {
  const { id: siteId, timezone, account_noun: noun } = site, now = Date.now();
  const [sources, streams] = await Promise.all([listSources(siteId), sourceStatus(siteId)]), variables = sourceNames(), words = { noun, nouns: plural(noun), timezone };
  const rows = sources.map((source): SourceRow => {
    const started = source.last_started_at?.getTime() ?? 0, read = source.last_ok_at?.getTime() ?? 0, reading = source.enabled && !source.last_error && (!read || (started > read && now - started < 30 * 60_000));
    return { id: source.id, name: source.name, url_env: source.url_env, mapping: source.mapping, enabled: source.enabled, reading, error: source.last_error, warnings: source.warnings, rows: Object.fromEntries(streams.filter(row => row.source_id === source.id).map(row => [row.stream, row.rows_synced])),
      state: reading ? (read ? "Reading now" : "Reading for the first time") : read ? `Last read ${ago(source.last_ok_at, now).toLowerCase()}, ${dateTime(source.last_ok_at!, timezone)}` : "Not read yet" };
  });
  const unused = variables.filter(name => !sources.some(source => source.url_env === name));
  return <Section title="Read from your own Postgres" hint="What already happened in your product becomes history here, without changing your code. The connection only reads.">
    {rows.map(source => <SourceCard key={source.id} {...words} siteId={siteId} source={source} variables={variables} />)}
    {rows.length === 0 ? (variables.length ? <SourceBuilder {...words} siteId={siteId} variables={variables} /> : hosted() ? <p className={ui.muted}>Databases cannot be connected here yet.</p> : <NoDatabase />) : unused.length > 0 && <AnotherSource key={rows.length} {...words} siteId={siteId} variables={unused} />}
  </Section>;
}
