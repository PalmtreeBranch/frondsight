import { domainToUnicode } from "node:url";
import { AskAdmin } from "@/components/app/ask-admin";
import { Section, ui } from "@/components/app/ui";
import { REPOSITORY } from "@/components/public/offer";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { isPublic } from "@/lib/checks.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { isNear, proposal, target } from "@/lib/domain/name.ts";
import { namesShown } from "@/lib/domain/shown.ts";
import { supportEmail } from "@/lib/operator.ts";
import { passed, pathKey } from "@/lib/through/path.ts";
import { PER_SITE } from "@/lib/workspace/caps.ts";
import { OwnNames } from "./names";
import { ThroughSite } from "./through";

/** The script comes from below the domain of the site without any of this. */
const isHome = (site: Site, origin: string) => isPublic(origin) && isNear(new URL(origin).hostname, site.hostnames);
const already = (origin: string) => `The script comes from ${new URL(origin).hostname} already, which is below the domain of this site.`;

/** On an install of one's own that takes no names: whether anything is missing at all, and what to do about it. */
function Nearby({ site, origin }: { site: Site; origin: string }) {
  const host = new URL(origin).hostname, name = proposal(site.hostnames) || "stats.example.com";
  if (isHome(site, origin)) return <Section title="With one DNS record"><p>{already(origin)} There is nothing left to do.</p></Section>;
  if (!isPublic(origin)) return <Section title="With one DNS record"><p>FrondSight answers at {origin}, which only this computer or network can reach. Once it is online, this page says what it takes.</p></Section>;
  return <Section title="With one DNS record" hint={`The script comes from ${host}. For this site that is another domain. A name below its own, such as ${name}, can lead to this server as well.`}>
    <div className={`${ui.card} ${ui.stack}`}>
      <p>With the Caddy that comes with FrondSight, set <span className={ui.code}>OWN_DOMAIN_TARGET={host}</span> and start it again. Then you add the name on this page, and its certificate comes by itself.</p>
      <p>With a proxy of your own, make a CNAME record for {name} that leads to {host}, and let the proxy answer to that name with the script and the way in for visits. The <a className={ui.link} href="/docs/own-domain#on-an-install-of-your-own">documentation</a> has the lines for Caddy and Nginx.</p>
      <p>On a platform such as Vercel, Railway or Render, add {name} to the domains of the app there, and make the record that the platform shows. Then load the script in your tag from that name.</p>
    </div>
  </Section>;
}

/** Two ways for the script to come from the site's own address, and what that changes. */
export async function DomainSettings({ site, member, origin }: { site: Site; member: Insider; origin: string }) {
  const editable = can(member.role, "share"), home = isHome(site, origin);
  return <>
    <p className={ui.lead}>Some browsers and blockers stop whatever comes from another domain. Let the script come from yours, and more visits are counted. <a className={ui.link} href="/docs/own-domain">How it works</a></p>
    {target() ? <OwnNames siteId={site.id} first={await namesShown(site)} hint={home ? `${already(origin)} You need a name of its own only when something stops the script all the same.` : undefined} proposal={proposal(site.hostnames)} most={hosted() ? PER_SITE.names : null} editable={editable} ask={editable ? undefined : <>Only an editor or an admin can change this. <AskAdmin workspace={site.workspace_id} /></>} /> : !hosted() && <Nearby site={site} origin={origin} />}
    {editable && <Section title="Through your own site" hint={home ? "You need this only when something stops the script all the same." : `${target() || !hosted() ? "When you cannot make a DNS record, your own server" : "Your own server"} can pass the script and the visits on.`}>
      <ThroughSite siteId={site.id} target={`${origin}/p/${pathKey(site.id)}`} address={site.hostnames[0] ? `https://${domainToUnicode(site.hostnames[0])}` : ""} report={supportEmail() ? `mailto:${supportEmail()}` : `${REPOSITORY}/issues`} last={passed(site.id)} now={Date.now()} /></Section>}
    <Section title="What this changes, and what it does not"><ul className={ui.bullets} style={{ paddingTop: 0 }}>
      <li>What a blocker takes is the visit, and with it the source of a sale. What your server and your payment provider tell us cannot be blocked, with or without this.</li>
      <li>It is no way around a no. Whoever left a browser out with <span className={ui.code}>?frondsight=ignore</span> stays out, and a browser with Global Privacy Control still gets no id that stays.</li>
      <li>Some lists look behind a name and can still find it. Nobody can promise that every visit is counted.</li>
      {target() && <li>At your name only the script and the way in for visits answer. No report, no sign-in and no other page can be opened there.</li>}
    </ul></Section>
  </>;
}
