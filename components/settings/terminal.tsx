import Link from "next/link";
import { cx, Section, ui } from "@/components/app/ui";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { isPublic } from "@/lib/checks.ts";

/** Whether the program signs in there: it sends a key over https, or to the computer it runs on. */
const takesKeys = (origin: string) => origin.startsWith("https://") || /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|$)/.test(origin);
/** The program that this install hands out, with its own address in every line. docs/terminal.md says more. */
export function Terminal({ origin }: { origin: string }) {
  return <Section title="In the terminal" hint="Every report as a command, and most changes too. It is one file for macOS, Linux and Windows, and needs Node 22 or later.">
    {!takesKeys(origin) && !isPublic(origin) && <p className={ui.hint}>It signs in over https only, or on the computer that FrondSight runs on. Give this address https first.</p>}
    <div className={cx(ui.card, ui.stack)}><ol className={ui.numbered}>
      <li>Get the program and make it a command:<CodeBlock language="bash" filename="Terminal" code={`curl -fo frondsight ${origin}/frondsight.cjs\nchmod +x frondsight\nsudo mv frondsight /usr/local/bin/`} /></li>
      <li>Sign in. Your browser opens, and you choose the sites and what it may do:<CodeBlock language="bash" filename="Terminal" code={`frondsight login ${origin}`} /></li>
      <li>Ask:<CodeBlock language="bash" filename="Terminal" code="frondsight sources --range 90d" /></li>
    </ol></div>
    <p className={ui.hint}><Link className={ui.link} href="/docs/terminal">Commands, filters, scripts and Windows</Link></p>
  </Section>;
}
