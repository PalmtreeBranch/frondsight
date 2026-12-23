import type { ReactNode } from "react";
import { cx, ui } from "@/components/app/ui";
import { REPOSITORY } from "@/components/public/offer";
import { hosted } from "@/lib/core/env.ts";
import styles from "./frame.module.css";

/** What stands around a shared page: no menu and no way into the app. */
export const SharedFrame = ({ children }: { children: ReactNode }) => <div className={styles.page}>
  <main className={cx(ui.main, styles.main)}>{children}</main>
  <footer className={styles.foot}>Made with <a className={ui.link} href={hosted() ? "/" : REPOSITORY} rel="noreferrer">FrondSight</a></footer>
</div>;
