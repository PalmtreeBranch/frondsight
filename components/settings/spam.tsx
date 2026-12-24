import { AskAdmin } from "@/components/app/ask-admin";
import { mostOf } from "@/lib/alerts/traffic.ts";
import { can, type Role } from "@/lib/auth/roles.ts";
import type { Site } from "@/lib/core/sites.ts";
import { clock, count, dateTime } from "@/lib/format.ts";
import { clockText, offered, removalOf, type Removal } from "@/lib/ingest/remove.ts";
import { sayShield, shieldNow } from "@/lib/ingest/shield.ts";
import { RemoveVisits, ShieldSwitch } from "./shield";

const HOUR = 3_600_000;
/** How far it is, in a sentence. */
function sayRemoval({ want, of, done, over, stopped }: Removal, timeZone: string): string {
  const noun = (n: number) => `${want.kind.slice(0, -1)}${n === 1 ? "" : "s"}`, gone = `${count(done)} ${noun(done)}`;
  if (!over) return done ? `${count(done)}${of ? ` of ${count(Math.max(of, done))}` : ""} ${noun(of ?? done)} are gone.` : "This begins in a moment.";
  return stopped ? `Stopped at ${clock(over, timeZone)}. ${gone} ${done === 1 ? "is" : "are"} gone.` : `${gone} ${done === 1 ? "was" : "were"} removed, ${dateTime(over, timeZone)}.`;
}

export const runningOf = (removal: Removal, timeZone: string) => ({ what: removal.what, said: sayRemoval(removal, timeZone), over: !!removal.over, share: removal.of ? Math.min(1, removal.done / removal.of) : null });

/** Protection from made-up visits, and taking out those that were counted. `rush` fills the form in with the last rush. */
export async function SpamSettings({ site, role, rush }: { site: Site; role: Role; rush: boolean }) {
  const [now, lists, last] = await Promise.all([shieldNow(site), offered(site.id), removalOf(site.id)]), removal = last && (last.want.kind !== "payments" || !last.over) ? last : null, since = rush ? site.shield_since : null, source = since && (await mostOf(site, since)).source?.[0], today = new Date();
  return <>
    <ShieldSwitch siteId={site.id} mode={site.shield} said={now && sayShield(now, site.timezone)} />
    <RemoveVisits key={`${rush} ${removal?.id}`} siteId={site.id} name={site.name} lists={{ ...lists, service: [...lists.service, "Direct"] }}
      first={{ from: clockText(new Date((since ?? today).getTime() - HOUR), site.timezone), to: clockText(new Date((since ?? today).getTime() + 60_000), site.timezone), service: source ?? "" }}
      running={removal && runningOf(removal, site.timezone)}
      ask={can(role, "delete") ? undefined : <AskAdmin workspace={site.workspace_id} gone />} />
  </>;
}
