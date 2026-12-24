import { AskAdmin } from "@/components/app/ask-admin";
import { NoDatabase, SourceBuilder } from "@/components/app/source-builder";
import { AnotherSource, SourceCard, type SourceRow } from "@/components/app/source-card";
import { Section, ui } from "@/components/app/ui";
import { CONNECTS, type Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { ago, dateTime } from "@/lib/format.ts";
import { outgoingIp } from "@/lib/operator.ts";
import { sourceNames } from "@/lib/sync/connection.ts";
import { listSources, sourceStatus, type Doing, type Listed } from "@/lib/sync/status.ts";
import { refusal } from "@/lib/usage/meter.ts";
import { roomFor } from "@/lib/workspace/caps.ts";
import { standing } from "@/lib/workspace/standing.ts";
import { Locked } from "./locked";

const soon = (at: Date | null, now: number) => { const minutes = at ? Math.ceil((at.getTime() - now) / 60_000) : 0; return minutes < 2 ? "in a moment" : minutes < 90 ? `in ${minutes} minutes` : `in about ${Math.round(minutes / 60)} hours`; };
/** A read that went down together with the server never says that it is over. A service takes it up again within minutes. */
const doingOf = ({ doing, last_started_at: began, last_ok_at: read }: Listed, now: number): Doing => (!hosted() && doing === "reading" && read && now - began!.getTime() >= 30 * 60_000 ? "read" : doing);
/** The line below the name. A service says when a database was last read only once it has been read to its end: a change puts that time back, so that the alerts wait. */
function stateOf(doing: Doing, { last_ok_at: read, due_at }: Listed, timezone: string, now: number): string {
  const last = read ? `Last read ${ago(read, now).toLowerCase()}, ${dateTime(read, timezone)}` : "Not read yet", reading = read ? "Reading now" : "Reading for the first time";
  if (!hosted()) return doing === "waiting" || doing === "reading" ? reading : last;
  switch (doing) {
    case "waiting": return read ? "Is read in a moment" : "Is read for the first time in a moment";
    case "reading": return reading;
    case "stopped": return "Waits until this workspace has room again";
    case "failed": return `Tried again ${soon(due_at, now)}`;
    case "paused": return "Nothing is read until you resume it";
    case "read": return last;
  }
}
/** Why no further database fits. Said before somebody has gone to look for an address. */
async function fullText(siteId: string): Promise<string | undefined> { try { await roomFor("databases", siteId); } catch (error) { if (error instanceof Error && !("code" in error)) return error.message; throw error; } }

/** The tab Database in the settings of a site. Viewers do not get here. */
export async function DatabaseSettings({ site, member }: { site: Site; member: Insider }) {
  const { id: siteId, workspace_id: home, timezone, account_noun: noun } = site, now = Date.now(), service = hosted(), place = await standing(home), locked = !place.reports;
  const [sources, streams, still, full] = await Promise.all([listSources(siteId), sourceStatus(siteId), place.collects ? undefined : refusal(site, "database"), locked ? undefined : fullText(siteId)]);
  // A service knows no such names. On an install of one's own they are those of all sites, so they are not for whoever is in for some.
  const chooses = service || member.all, variables = chooses ? sourceNames() : [];
  // Whoever is suspended is not helped by a plan.
  const shared = { keeps: !can(member.role, "remove"), siteId, noun, nouns: plural(noun), timezone, ...(service ? { ip: outgoingIp(), plan: place.state === "suspended" ? undefined : `/workspace/${home}` } : {}) };
  const rows = sources.map((source): SourceRow => {
    const halted = !!still && source.enabled, doing = halted ? "stopped" : doingOf(source, now), reading = doing === "waiting" || doing === "reading";
    return { id: source.id, name: source.name, url_env: source.url_env, address: source.address, mapping: source.mapping, doing, state: halted ? "Waits until this workspace is open again" : stateOf(doing, source, timezone, now), watch: reading && (!service || !source.last_ok_at),
      // What failed before nothing was read any more is not tried again, so nobody has to do anything about it.
      error: service && (halted || doing === "paused") ? null : source.last_error, warnings: halted ? [still.text, ...source.warnings] : source.warnings,
      rows: Object.fromEntries(streams.filter(row => row.source_id === source.id).map(row => [row.stream, row.rows_synced])) };
  });
  const unused = variables.filter(name => !sources.some(source => source.url_env === name));
  return <Section title="Read from your own Postgres" hint="What already happened in your product becomes history here, without changing your code. The connection only reads.">
    {rows.map(source => <SourceCard key={source.id} {...shared} source={source} variables={variables} locked={locked} />)}
    {locked ? !(still && rows.some(row => row.doing === "stopped")) && <Locked standing={place} workspaceId={home} />
      : full !== undefined ? <p className={ui.muted}>{full}</p>
      : !chooses ? <p className={ui.muted}>{CONNECTS} <AskAdmin workspace={home} /></p>
        : rows.length === 0 ? (service || variables.length ? <SourceBuilder {...shared} variables={variables} /> : <NoDatabase />)
          : (service || unused.length > 0) && <AnotherSource key={rows.length} {...shared} variables={unused} />}
  </Section>;
}
