import { headers } from "next/headers";
import type { ReactNode } from "react";
import { Mark } from "@/components/app/mark";
import { cx, ui } from "@/components/app/ui";
import { signInPath } from "@/lib/auth/rules.ts";
import { hosted } from "@/lib/core/env.ts";
import { isOpenDemo } from "@/lib/demo/open.ts";
import { exampleLink, operator, ownSite, statusPage, supportEmail } from "@/lib/operator.ts";
import { REPOSITORY } from "@/lib/repository.ts";
import styles from "./frame.module.css";
import { signedIn } from "./signed-in.ts";
import { Shut } from "./shut";

/**
 * What stands around every page that visitors of a hosted install can read, and around the documentation on every install.
 * Its links are plain ones: each page is loaded as a whole, so the script of `OWN_SITE` counts these pages and never goes along
 * into the app, where addresses name customers. Whoever is signed in already finds the way back into the app in place of the
 * one to sign in. An install of one's own has no prices and no terms, so there it is only a way back.
 */
export async function PublicFrame({ children }: { children: ReactNode }) {
  const [head, inside] = await Promise.all([headers(), signedIn()]), here = head.get("x-path")?.split("?")[0], service = hosted(), site = service && ownSite();
  const link = (href: string, label: string) => <a href={href} aria-current={here === href ? "page" : here?.startsWith(`${href}/`) ? "true" : undefined}>{label}</a>;
  const docs = link("/docs", "Docs"), news = link("/news", "What is new"), door = !service ? <a href="/">Back to FrondSight</a> : inside ? <a href="/">Open FrondSight</a>
    // Whoever signs in while they read on goes on reading there, with the lines for their own site.
    : /^\/(docs|news)(\/|$)/.test(here ?? "") ? <a href={signInPath(head.get("x-path"))} rel="nofollow">Sign in</a> : link("/login", "Sign in");
  const example = exampleLink(), status = statusPage(), prices = link("/pricing", "Pricing"), shown = isOpenDemo(example?.slice(1) ?? "") ? "Demo" : "Live example", live = example && <a href={example} className={styles.spare}>{shown}</a>;
  // What is not there on this install is missing, and never a link that leads nowhere.
  const groups: [name: string, links: ReactNode[]][] = [
    ["FrondSight", [prices, example && <a href={example}>{shown}</a>, news, status && <a href={status} rel="noreferrer">Status</a>, door]],
    ["Learn", [docs, link("/guides", "Guides"), link("/compare", "Next to other tools"), link("/docs/install", "Install guides"), link("/docs/api", "API"), link("/bots", "Bots that read websites")]],
    ["Free to use", [<a href={REPOSITORY}>Source code</a>, link("/docs/hosting", "Run it yourself")]],
    ["Legal", [link("/terms", "Terms"), link("/privacy", "Privacy"), link("/dpa", "Data processing")]],
  ];
  return <div className={styles.page}>
    <a className={cx(ui.skip, styles.skip)} href="#content">Skip to the content</a>
    <header className={styles.top} data-arc-density="comfortable">
      <Shut />
      <div className={styles.bar}>
        <a href="/" className={styles.brand}><Mark field size={28} />FrondSight</a>
        <nav className={cx(styles.nav, inside && styles.inside)} aria-label="Main">{docs}{service ? <>{prices}{live}</> : news}{door}</nav>
      </div>
    </header>
    <main id="content" tabIndex={-1} className={styles.main}>{children}</main>
    {service && <footer className={styles.foot} data-arc-density="comfortable">
      <div className={styles.bottom}>
        <Imprint />
        <nav className={styles.groups} aria-label="All pages">{groups.map(([name, links], i) => <div key={name}>
          <h2 id={`foot-${i}`}>{name}</h2>
          <ul aria-labelledby={`foot-${i}`}>{links.map((one, j) => one && <li key={j}>{one}</li>)}</ul>
        </div>)}</nav>
      </div>
    </footer>}
    {site && <script defer src="/f.js" data-site={site} nonce={head.get("x-nonce") ?? undefined} suppressHydrationWarning />}
  </div>;
}

/** Who runs this service and how to reach them. While a setting is missing, what is known. */
function Imprint() {
  const who = operator(), email = supportEmail();
  return <address className={styles.imprint}>
    {who && <><strong>{who.name}</strong><span>{who.address}</span>{who.number && <span>Registration number {who.number}</span>}{who.vat && <span>VAT number {who.vat}</span>}</>}
    {email && <a href={`mailto:${email}`}>{email}</a>}
  </address>;
}
