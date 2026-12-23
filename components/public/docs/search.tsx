"use client";
import styles from "./docs.module.css";
/** The field that stands above all chapters. Without scripts it leads to the page with everything that was found. */
export function Search({ site, asked = "" }: { site?: string; asked?: string }) {
  return <form role="search" action="/docs/search" className={styles.search}>
    <input type="search" name="q" defaultValue={asked} maxLength={200} aria-label="Search the docs" placeholder="Search the docs" autoComplete="off" />
    {site && <input type="hidden" name="site" value={site} />}
  </form>;
}
