import { domainToUnicode } from "node:url";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { BOTS, CLASSES, KINDS } from "@/lib/bots/data.ts";
import { COMPANIES, idsOf, nameOf } from "@/lib/bots/groups.ts";
import { botMonth } from "@/lib/bots/count.ts";
import { botSettings } from "@/lib/bots/settings.ts";
import { isPublic } from "@/lib/checks.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { count, date, several } from "@/lib/format.ts";
import { botsBySite, botState } from "@/lib/query/bots.ts";
import { BotRules } from "./bots-rules";
import { BotSetup } from "./bots-setup";

/** Everything that can be left out or hidden: what bots come for, what the others do, whole companies, and each bot by itself. */
const GROUPS: [group: string, word: string, ids: string[]][] = [["What they come for", "class", Object.keys(CLASSES)], ["Kinds", "kind", Object.keys(KINDS)], ["Companies", "company", [...COMPANIES.keys()].sort()]];
const CHOICES = [
  ...GROUPS.flatMap(([group, word, ids]) => ids.map(id => `${word}:${id}`).map(value => ({ value, label: nameOf(value), detail: several(idsOf([value]).size, "bot"), group }))),
  ...[...BOTS].sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name, company }) => ({ value: id, label: name, detail: company, keywords: [company], group: "Single bots" })),
];

/** How the server of a site tells us which bots read it, and what of that is counted. */
export async function BotsSettings({ site, origin }: { site: Site; origin: string }) {
  const [state, month, [here]] = await Promise.all([botState(site), hosted() ? botMonth(site.workspace_id) : null, hosted() ? botsBySite([site]) : []]), { off, proven, hidden, unseen } = botSettings(site), host = site.hostnames[0];
  const next = month && date(new Date(Date.UTC(Number(month.month.slice(0, 4)), Number(month.month.slice(5)), 1)), "UTC"), some = !!here && !!month && here.fetches < month.used;
  return <>
    <Section title="See which bots read your site" hint="Assistants and search engines run no scripts, so your own server has to tell. It sends which bot opened which page, and nothing about people.">
      {month && month.room !== null && (month.over > 0 ? <Alert tone="warning" title="The room for visits of bots is full">{`${count(month.over)} were not counted. It begins again on ${next}, or with a larger plan.`}</Alert>
        : month.used > 0 && <p className={ui.hint}>{`${count(month.used)} of ${count(month.room)} visits of bots this month, beside the events of your plan${some ? `, and ${count(here.fetches)} of them on this site` : ""}. It begins again on ${next}.`}</p>)}
      <BotSetup siteId={site.id} origin={origin} site={host ? `https://${host}` : ""} online={isPublic(origin)} connected={!!state.last} />
    </Section>
    <BotRules siteId={site.id} settings={{ off, proven, hidden, unseen }} choices={CHOICES} room={!!month && month.room !== null} />
    {host && host !== domainToUnicode(host) && <p className={ui.hint}>{`${host} is ${domainToUnicode(host)} as your server writes it.`}</p>}
  </>;
}
