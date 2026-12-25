import Link from "next/link";
import { ConnectedApps } from "@/components/app/connected-apps";
import { QueryTabs } from "@/components/app/controls";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import type { TabProps } from "@/components/workspace/tab.ts";
import { listApps, mcpAddress } from "@/lib/auth/oauth.ts";
import { can } from "@/lib/auth/roles.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { isPublic } from "@/lib/checks.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { Assistants } from "./assistants";
import { appRow, keyPlace, keyRows } from "./key-rows.ts";
import { Keys, NewKey, type KeyPlace } from "./keys";
import { Terminal } from "./terminal";

/** The lists of keys and apps: of one site, or of the whole workspace. Whoever looks after keys sees those of everybody. */
async function Lists({ member, place, site }: { member: Insider; place: KeyPlace; site?: string }) {
  const keeps = can(member.role, "keys"), [rows, apps] = await Promise.all([keyRows(member, place, site), listApps(site ? { site } : { workspace: place.workspace })]), now = Date.now();
  const seen = apps.filter(app => keeps || app.member_id === member.id).map(app => appRow(app, member.id, place.sites, member.all, now));
  return <>
    <Section title="Connected apps" hint={keeps ? "Everybody can connect apps of their own. You see all of them." : "The apps that you connected."}>{seen.length ? <ConnectedApps apps={seen} /> : <p className={ui.muted}>No app is connected.</p>}</Section>
    <Section title="Keys" id="keys" hint={`A key opens what you tick, and nothing else. ${keeps ? "Everybody can make their own. You see all of them." : "You see the ones that you made."}`} action={<NewKey place={place} />}><Keys rows={rows} place={place} /></Section>
  </>;
}

/** The tab of a site. Only an install of one's own has the switch: a service shows all of a workspace on the page of the workspace. */
export async function ApiSettings({ site, member, origin, every }: { site: Site; member: Insider; origin: string; every: boolean }) {
  const place = await keyPlace(member, site.workspace_id, origin, site.id), all = !hosted() && every, keeps = can(member.role, "keys");
  return <>
    <Section title="Ask from an assistant" hint="Claude, ChatGPT and others run the same reports as you, so you can ask why a funnel drops instead of clicking through it. They can change something only if you allow that when you connect them.">
      {!isPublic(origin) && <Alert tone="info" title="claude.ai cannot reach this address">It needs one that is on the internet and starts with https. A program on this computer, such as Claude Code, can use it as it is.</Alert>}
      <Assistants address={mcpAddress(origin)} />
      <p className={ui.hint}><Link className={ui.link} href="/docs/claude">What they can read and change</Link></p>
    </Section>
    <Terminal origin={origin} />
    {!hosted() && place.sites.length > 1 && <div><QueryTabs name="of" label="Whose keys and apps" fallback="site" value={all ? "all" : "site"} options={[{ value: "site", label: "This site" }, { value: "all", label: "All sites" }]} /></div>}
    <Lists member={member} place={place} site={all ? undefined : site.id} />
    {hosted() && member.all && place.sites.length > 1 && <p className={ui.hint}>{keeps ? "These open this site. " : "Yours that open this site. "}<Link className={ui.link} href={`/workspace/${site.workspace_id}?tab=keys`}>See those of every site</Link></p>}
  </>;
}

/** The tab of a workspace, with the keys and apps of all of its sites. */
export async function KeysSection({ workspace, member }: TabProps) {
  return <Lists member={member} place={await keyPlace(member, workspace.id, await requestOrigin())} />;
}
