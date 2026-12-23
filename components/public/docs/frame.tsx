import type { ReactNode } from "react";
import { library, type Sheet } from "@/lib/docs/read.ts";
import { hosted } from "@/lib/core/env.ts";
import styles from "./docs.module.css";
import { reading } from "./reading.ts";
import { Search } from "./search";

/** What stands beside every chapter: the search and all chapters. On a small screen they are behind a line to open. */
export async function DocsFrame({ children }: { children: ReactNode }) {
  const { here, way, site, sites } = await reading(), open = library().all.get(here.replace(/^\/docs\//, ""));
  const groups = <Groups open={open} way={way} />;
  return <div className={styles.docs} data-arc-density="comfortable">
    <div className={styles.side}>
      <Search site={sites.length > 1 ? site?.id : undefined} />
      <details className={styles.fold}><summary>All chapters</summary>{groups}</details>
      <nav className={styles.tree} aria-label="All chapters">{groups}</nav>
    </div>
    {children}
  </div>;
}

const Entry = ({ one, open, way }: { one: Sheet; open?: Sheet; way: (to: string) => string }) => <a href={way(`/docs/${one.path}`)} aria-current={one.path === open?.path ? "page" : undefined}>{one.name}</a>;
/** All chapters in their groups. What is made from the code stands below its chapter, on the pages of that chapter. */
const Groups = ({ open, way }: { open?: Sheet; way: (to: string) => string }) => library().groups.map(group => <section key={group.title}>
  <p>{group.title}</p>
  <ul>{group.sheets.map(one => <li key={one.path}><Entry one={one} open={open} way={way} />
    {one.below.length > 0 && [open?.path, open?.above].includes(one.path) && <ul>{one.below.map(inner => <li key={inner.path}><Entry one={inner} open={open} way={way} /></li>)}</ul>}
  </li>)}</ul>
</section>);

/** Only a service has chapters that are not for whoever reads them there. */
export const noteOf = (group: string) => (hosted() ? library().groups.find(({ title }) => title === group)?.note : undefined);
