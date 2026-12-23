import { ui } from "@/components/app/ui";
import styles from "@/components/public/docs/docs.module.css";

export default function NotFound() {
  return <article className={styles.text}><header><h1>There is no such chapter</h1></header><p>It may have another name now. Search for a word from it, or look through <a className={ui.link} href="/docs">all chapters</a>.</p></article>;
}
