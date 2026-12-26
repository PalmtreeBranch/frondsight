import { headers } from "next/headers";
import type { ReactNode } from "react";
import { Mark } from "@/components/app/mark";
import { cx, ui } from "@/components/app/ui";
import { operator, ownSite, supportEmail } from "@/lib/operator.ts";
import styles from "./frame.module.css";
import { REPOSITORY } from "./offer";
import { signedIn } from "./signed-in.ts";

/**
 * What stands around every page that visitors of a hosted install can read. Its links are plain ones: each page is loaded as
 * a whole, so the script of `OWN_SITE` counts these pages and never goes along into the app, where addresses name customers.
 * Whoever is signed in already finds the way back into the app in place of the one to sign in.
 */
export async function PublicFrame({ children }: { children: ReactNode }) {
  const [head, inside] = await Promise.all([headers(), signedIn()]), here = head.get("x-path")?.split("?")[0], site = ownSite();
  const link = (href: string, label: string) => <a href={href} aria-current={here === href ? "page" : undefined}>{label}</a>, door = inside ? link("/", "Open FrondSight") : link("/login", "Sign in");
  return <div className={styles.page}>
    <a className={cx(ui.skip, styles.skip)} href="#content">Skip to the content</a>
    <header className={styles.top} data-arc-density="comfortable">
      <div className={styles.bar}>
        <a href="/" className={styles.brand}><Mark field size={28} />FrondSight</a>
        <nav className={cx(styles.nav, inside && styles.inside)} aria-label="Main">{link("/pricing", "Pricing")}{link("/docs", "Docs")}<a href={REPOSITORY} className={styles.spare}>Source code</a>{door}</nav>
      </div>
    </header>
    <main id="content" tabIndex={-1} className={styles.main}>{children}</main>
    <footer className={styles.foot} data-arc-density="comfortable">
      <div className={styles.bottom}>
        <Imprint />
        <nav aria-label="All pages"><ul className={styles.links}>
          <li>{link("/pricing", "Pricing")}</li><li>{link("/terms", "Terms")}</li><li>{link("/docs", "Docs")}</li>
          <li>{link("/privacy", "Privacy")}</li><li>{door}</li><li>{link("/dpa", "Data processing")}</li>
          <li><a href={REPOSITORY}>Source code</a></li>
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
