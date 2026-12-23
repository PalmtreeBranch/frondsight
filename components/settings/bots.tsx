import { domainToUnicode } from "node:url";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { CLASSES, KINDS } from "@/lib/bots/data.ts";
import { COMPANIES, nameOf } from "@/lib/bots/groups.ts";
import { botMonth } from "@/lib/bots/count.ts";
import { botSettings } from "@/lib/bots/settings.ts";
import { isPublic } from "@/lib/checks.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { count, date } from "@/lib/format.ts";
import { botState } from "@/lib/query/bots.ts";
import { BotRules } from "./bots-rules";
import { BotSetup } from "./bots-setup";

/** How the server of a site tells us which bots read it, and what of that is counted. */
export async function BotsSettings({ site, origin }: { site: Site; origin: string }) {
  const [state, month] = await Promise.all([botState(site), hosted() ? botMonth(site.workspace_id) : null]), { off, proven, hidden } = botSettings(site), host = site.hostnames[0];
  const next = month && date(new Date(Date.UTC(Number(month.month.slice(0, 4)), Number(month.month.slice(5)), 1)), "UTC"), words = [...Object.keys(CLASSES).map(id => `class:${id}`), ...Object.keys(KINDS).map(id => `kind:${id}`), ...[...COMPANIES.keys()].sort().map(id => `company:${id}`)];
  return <>
    <Section title="See which bots read your site" hint="Assistants and search engines run no scripts, so your own server has to tell. It sends which bot opened which page, and nothing about people.">
      {month && month.room !== null && (month.over > 0 ? <Alert tone="warning" title="The room for visits of bots is full">{`${count(month.over)} were not counted. It begins again on ${next}, or with a larger plan.`}</Alert>
        : month.used > 0 && <p className={ui.hint}>{`${count(month.used)} of ${count(month.room)} visits of bots this month, beside the events of your plan. It begins again on ${next}.`}</p>)}
      <BotSetup siteId={site.id} origin={origin} site={host ? `https://${host}` : ""} online={isPublic(origin)} connected={!!state.last} />
    </Section>
    <Section title="What is counted" hint="What you leave out is not counted from now on, and cannot be brought back."><BotRules siteId={site.id} off={off.map(id => ({ id, name: nameOf(id) }))} proven={proven} hidden={hidden}
      choices={words.filter(id => !off.includes(id)).map(id => ({ value: id, label: `${id.startsWith("class:") ? "All of " : id.startsWith("kind:") ? "Other: " : ""}${nameOf(id)}` }))} /></Section>
    {host && host !== domainToUnicode(host) && <p className={ui.hint}>{`${host} is ${domainToUnicode(host)} as your server writes it.`}</p>}
  </>;
}
