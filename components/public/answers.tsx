import type { ReactNode } from "react";
import { cx } from "@/components/app/ui";
import styles from "./answers.module.css";
import page from "./page.module.css";

/** Questions with their answers next to them, all of them open, because people look over them. `beside` stays in sight while they read. */
export const Answers = ({ id, title, beside, children }: { id: string; title: string; beside?: ReactNode; children: ReactNode }) => <section className={cx(page.inside, styles.answers)} aria-labelledby={id}>
  <h2 id={id}>{title}</h2>
  <div className={styles.list}>{children}</div>
  {beside && <div className={styles.again}>{beside}</div>}
</section>;
export const Answer = ({ to, children }: { to: string; children: ReactNode }) => <div><h3>{to}</h3><div>{children}</div></div>;
