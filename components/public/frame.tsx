import { headers } from "next/headers";
import type { ReactNode } from "react";
import { Mark } from "@/components/app/mark";
import { cx, ui } from "@/components/app/ui";
import { operator, ownSite, supportEmail } from "@/lib/operator.ts";
import styles from "./frame.module.css";

export const REPOSITORY = "https://github.com/PalmtreeBranch/frondsight";

/**
 * What stands around every page that visitors of a hosted install can read. Its links are plain ones: each page is loaded as
 * a whole, so the script of `OWN_SITE` counts these pages and never goes along into the app, where addresses name customers.
 */
export async function PublicFrame({ children }: { children: ReactNode }) {
  const head = await headers(), here = head.get("x-path")?.split("?")[0], site = ownSite();
  const link = (href: string, label: string) => <a href={href} aria-current={here === href ? "page" : undefined}>{label}</a>;
  return <div className={styles.page}>
    <a className={cx(ui.skip, styles.skip)} href="#content">Skip to the content</a>
    <header className={styles.top} data-arc-density="comfortable">
      <div className={styles.bar}>
        <a href="/" className={styles.brand}><Mark field size={28} />FrondSight</a>
        <nav className={styles.nav} aria-label="Main">{link("/pricing", "Pricing")}<a href={REPOSITORY} className={styles.spare}>Source code</a>{link("/login", "Sign in")}</nav>
      </div>
    </header>
    <main id="content" tabIndex={-1} className={styles.main}>{children}</main>
    <footer className={styles.foot} data-arc-density="comfortable">
      <div className={styles.bottom}>
        <Imprint />
        <nav aria-label="All pages"><ul className={styles.links}>
          <li>{link("/pricing", "Pricing")}</li><li>{link("/terms", "Terms")}</li><li>{link("/login", "Sign in")}</li>
          <li>{link("/privacy", "Privacy")}</li><li><a href={REPOSITORY}>Source code</a></li><li>{link("/dpa", "Data processing")}</li>
        </ul></nav>
      </div>
    </footer>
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
