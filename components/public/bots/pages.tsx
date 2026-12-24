import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BOTS_READ_ON, CLASSES, KINDS, PUBLIC_BOTS, PUBLIC_COUNTS, publicBot, ROBOTS_ONLY, UNNAMED, type PublicBot } from "@/lib/bots/public.ts";
import { hosted, publicUrl } from "@/lib/core/env.ts";
import { date } from "@/lib/format.ts";
import { signupOpen } from "@/lib/operator.ts";
import { Code } from "../docs/code";
import docs from "../docs/docs.module.css";
import { publicMetadata } from "../metadata.ts";
import { reader } from "../signed-in.ts";
import { Structured } from "../structured";
import styles from "./bots.module.css";
import { List } from "./list";

/** What a bot comes for, in a word. Those that do neither of the three say what they do instead. */
const labelOf = ({ class: kind, kind: does }: PublicBot) => (kind === "other" && does ? KINDS[does] : CLASSES[kind].label);
/** What is known about a bot stands where somebody looks for it: how sure one can be of it beside the proofs, and everything else below its user agent. */
export const aboutProof = (note: string) => /\bprove|unproven|weak sign|\bsign(?:ed|ature)\b|verified mode|list of its addresses/.test(note);
/** What happens to whoever keeps it out. */
const LOSES: Partial<Record<PublicBot["class"], string>> = { search: "Without it your pages can disappear from the search that it collects for.", answer: "Without it the assistant cannot open your page when somebody asks about it." };
const COMPANIES = new Set(PUBLIC_BOTS.map(bot => bot.company)).size, WHEN = date(`${BOTS_READ_ON}T12:00:00Z`, "UTC");
/** For robots.txt: everything that collects pages for training, and the two words by which Google and Apple are asked. */
export const TRAINING = [...PUBLIC_BOTS.filter(bot => bot.class === "training" && bot.keepOut.robots).map(bot => bot.keepOut.robots!.replace("\nDisallow: /", "")), "User-agent: Google-Extended", "User-agent: Applebot-Extended", "Disallow: /"].join("\n");

export const botsMetadata = (): Metadata => publicMetadata("/bots", "Bots that read websites", `${PUBLIC_BOTS.length} bots of ${COMPANIES} companies, from GPTBot to Googlebot: what each one comes for, how to prove that it is the real one, and how to keep it out.`);
/** Asks who reads it first, as the page does. */
export async function botMetadata(id: string): Promise<Metadata> {
  await reader(); const bot = publicBot(id) ?? notFound();
  const whole = `${bot.name} is a bot of ${bot.company}. ${bot.does}`;
  return publicMetadata(`/bots/${id}`, { absolute: `${bot.name}: what it is, how to prove it, how to block it` }, whole.length > 160 ? bot.does : whole);
}

const Counted = () => <section className={docs.text}>
  <h2 id="counted">Which of them read your site?</h2>
  <p>They run no scripts, so most statistics never see them. FrondSight hears from your own server which bot asked for which page, checks whether it is the real one, and shows what it looked for in vain. <a className={docs.said} href="/docs/bots">How it works</a>{signupOpen() && <>, and <a className={docs.said} href="/pricing">what it costs</a></>}.</p>
</section>;

export async function BotsPage() {
  await reader();
  return <article className={docs.news} data-arc-density="comfortable">
    <header><h1>Bots that read websites</h1><p>{PUBLIC_BOTS.length} bots of {COMPANIES} companies: what each one comes for, how to make sure that it is the real one, and how to keep it out. It comes from the pages of their makers, as they stood on {WHEN}. Where a maker says nothing, the page of the bot tells you so.</p></header>
    <List lines={PUBLIC_BOTS.map(bot => ({ id: bot.id, name: bot.name, company: bot.company, kind: bot.class, label: labelOf(bot), does: bot.does, names: bot.names }))} kinds={[{ value: "all", label: "All" }, ...Object.entries(CLASSES).map(([value, { label }]) => ({ value, label: `${label} ${PUBLIC_COUNTS[value as keyof typeof CLASSES]}` }))]} />
    <section className={docs.text}>
      <h2 id="training">Ask those that train models to stay away</h2>
      <p>These lines in <code>/robots.txt</code> ask everything in this list that collects pages for training. The last two names are no bots. They are the words by which Google and Apple are asked. It is a request, and each of them decides whether to follow it.</p>
      <Code code={TRAINING} language="text" about="Lines for robots.txt" />
      <h2 id="robots">Names that stand only in robots.txt</h2>
      <p>No visit ever carries them. They tell another bot what may be done with what it reads.</p>
      <dl className={styles.facts} data-wide>{ROBOTS_ONLY.map(({ token, company, means, source }) => <div key={token}><dt><a className={docs.said} href={source}>{token}</a></dt><dd>{company}. {means}</dd></div>)}</dl>
      <h2 id="unnamed">Bots that do not say who they are</h2>
      <p>Nobody can recognise them by their user agent, so they are counted nowhere.</p>
      <dl className={styles.facts}>{UNNAMED.map(({ company, what, why, source }) => <div key={what}><dt>{company}</dt><dd>{what}. {why} <a className={docs.said} href={source}>Source</a></dd></div>)}</dl>
    </section>
    <Counted />
  </article>;
}

export async function BotPage({ id }: { id: string }) {
  await reader();
  const bot = publicBot(id) ?? notFound(), { name, company, keepOut, proofs, names } = bot, others = PUBLIC_BOTS.filter(one => one.companyId === bot.companyId && one.id !== id), address = hosted() && publicUrl();
  const notes = bot.notes.filter(note => !keepOut.robotsText.includes(note)), doubts = notes.filter(aboutProof), rest = notes.filter(note => !aboutProof(note));
  return <article className={docs.news} data-arc-density="comfortable">
    {address && <Structured data={{ "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "Bots", item: `${address}/bots` }, { "@type": "ListItem", position: 2, name, item: `${address}/bots/${id}` }] }} />}
    <header><p className={docs.back}><a href="/bots">← Bots that read websites</a></p><h1>{name}</h1><p>{bot.does}</p></header>
    <div className={docs.text}>
      <dl className={styles.facts}>
        <div><dt>Made by</dt><dd>{company}</dd></div>
        <div><dt>Comes for</dt><dd>{labelOf(bot)}. {bot.class === "other" ? "" : CLASSES[bot.class].text}</dd></div>
        {names.length > 0 && <div><dt>In your log</dt><dd>Look for {names.map((one, i) => <span key={one}>{i > 0 && (i === names.length - 1 ? " or " : ", ")}<code>{one}</code></span>)}, in small or capital letters.</dd></div>}
      </dl>
      <h2 id="agent">Its user agent</h2>
      {bot.agent ? <><Code code={bot.agent} language="text" about={`The user agent of ${name}`} />{/W\.X\.Y\.Z/.test(bot.agent) && <p>W.X.Y.Z stands for the version of Chrome, which changes.</p>}</> : <p>{names.length ? "No complete one is known." : "It has that of a browser. Only its signature shows who it is."}</p>}
      {rest.map(note => <p key={note}>{note}</p>)}
      <h2 id="proof">Is it the real one?</h2>
      {proofs.length > 0 && <><p>Anybody can send this user agent. {proofs.length > 1 ? "Any one of these proves who it is." : "This proves who it is."}</p>
        <ul>{proofs.map(({ by, text, links, command }) => <li key={by}><p>{text}</p>{links.length > 0 && <p>{links.map((link, i) => <span key={link}>{i > 0 && ", "}<a className={docs.said} href={link}>{link.replace(/^https:\/\//, "")}</a></span>)}</p>}
          {command && <><p>Ask for the name with the address from your log, and then for the address with the name that comes back.</p><Code code={command} language="bash" about="What to type" /></>}</li>)}</ul></>}
      {doubts.map(note => <p key={note}>{note}</p>)}
      <h2 id="keep-out">How to keep it out</h2>
      {LOSES[bot.class] && <p>{LOSES[bot.class]}</p>}
      <p>{keepOut.robotsText}</p>{keepOut.robots && <Code code={keepOut.robots} language="text" about="Lines for robots.txt" />}
      <p>{keepOut.nginxText}{keepOut.nginx && " For Nginx, inside the server block:"}</p>{keepOut.nginx && <Code code={keepOut.nginx} language="nginx" about="A line for Nginx" />}
      {others.length > 0 && <><h2 id="others">Others from {company}</h2><ul>{others.map(one => <li key={one.id}><a className={docs.said} href={`/bots/${one.id}`}>{one.name}</a>, {labelOf(one).toLowerCase()}</li>)}</ul></>}
      {bot.source && <p>From <a className={docs.said} href={bot.source}>the page of {company}</a>, as it stood on {WHEN}.</p>}
    </div>
    <Counted />
  </article>;
}
