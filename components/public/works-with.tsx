import { GUIDES } from "@/lib/install.ts";
import { PROVIDERS, TRIED, type Provider } from "@/lib/payments/names.ts";
import styles from "./works-with.module.css";

/** Every website that has a guide, each with the way to it, and last what is left for all others. The names come from the guides, so a new one stands here by itself. */
export function Websites() {
  const own = GUIDES.filter(({ key }) => key !== "html");
  return <ul className={styles.names} aria-label="Websites with a guide">
    {own.map(({ key, label }) => <li key={key}><a href={`/docs/install/${key}`}>{label}</a></li>)}
    <li><a href="/docs/install/html">Anything else that can load a script</a></li>
  </ul>;
}

/** Everybody who can tell us about payments, and which of them are test versions. */
export function payments(): { tried: string; untried: string } {
  const names = (own: boolean) => listed((Object.keys(PROVIDERS) as Provider[]).filter(key => TRIED.includes(key) === own).map(key => PROVIDERS[key]));
  return { tried: names(true), untried: names(false) };
}
const listed = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");
