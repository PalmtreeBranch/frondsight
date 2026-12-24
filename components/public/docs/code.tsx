import { Copy } from "./copy";
import styles from "./docs.module.css";
import { paint } from "./paint";

/** Lines to copy. The box scrolls by itself, by keyboard too, and the page stays as wide as the screen. */
export function Code({ code, language, about }: { code: string; language: string; about: string }) {
  return <figure className={styles.code} data-language={language}><pre tabIndex={0} role="group" aria-label={about}><code>{paint(code, language)}</code></pre><Copy value={code} /></figure>;
}
