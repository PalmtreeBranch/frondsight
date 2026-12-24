import Link from "next/link";
import { ago, count, percent } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import type { Query } from "@/lib/page.ts";
import { CLASSES, KINDS } from "@/lib/bots/data.ts";
import { botById } from "@/lib/bots/known.ts";
import { errorShare, type BotCompany, type BotFile, type BotPage, type BotRow, type NeverFetched } from "@/lib/query/bots.ts";
import type { Range } from "@/lib/query/range.ts";
import { LineTick } from "./line-ticks";
import name from "./source-name.module.css";
import { Delta, Section, Table, ui } from "./ui";

interface Place { path: string; query: Query; range: Range }
const wrong = (sums: BotRow | BotCompany) => { const share = errorShare(sums); return share ? percent(share) : ""; };
const list = (names: string[], most = 3) => names.slice(0, most).join(", ") + (names.length > most ? ` and ${names.length - most} more` : "");

/** Each company with its bots below it. A click narrows the page to one of them, a tick draws it. */
export function Companies({ companies, place: { path, query, range }, all }: { companies: BotCompany[]; place: Place; all: boolean }) {
  const now = Date.now(), some = all ? companies : companies.slice(0, 12), to = (word: string) => withQuery(path, query, { bot: word, p: null }), hour = (at: string | null) => (at ? ago(at, now) : "");
  return <Section title="Who read them" action={companies.length > some.length && <Link className={ui.link} scroll={false} href={withQuery(path, query, { all: "1" })}>Show all {companies.length}</Link>}><Table label="Bots by company" head={[{ label: "Bot" }, { label: "What for" }, { label: "Pages fetched", num: true }, { label: "Change", num: true }, { label: "Errors", num: true }, { label: "Last" }]}>
    {some.flatMap(company => {
      const only = company.bots.length === 1 ? company.bots[0] : undefined, purpose = (bot: BotRow) => (bot.class === "other" && bot.kind ? KINDS[bot.kind] : CLASSES[bot.class].label);
      const row = (item: BotRow | BotCompany, word: string, label: string, of: string, does?: string) => <tr key={word}><td><span className={name.name}><LineTick value={word} name={label} /><span className={name.words}>{word.startsWith("company:") || only ? <strong><Link className={ui.link} href={to(word)}>{label}</Link></strong> : <span className={ui.under}><Link className={ui.link} href={to(word)} title={does}>{label}</Link></span>}</span></span></td>
        <td className={ui.muted}>{of}</td><td className={ui.num}>{count(item.fetches)}</td><td className={ui.num}><Delta range={range} value={item.fetches} previous={item.before} /></td><td className={ui.num}>{wrong(item)}</td><td className={ui.muted}>{hour(item.last)}</td></tr>;
      if (only) return [row(only, only.id, only.name === company.name ? only.name : `${only.name}, ${company.name}`, purpose(only), botById(only.id)?.does)];
      return [row(company, `company:${company.id}`, company.name, list([...new Set(company.bots.map(purpose))])), ...company.bots.map(bot => row(bot, bot.id, bot.name, purpose(bot), botById(bot.id)?.does))];
    })}
  </Table></Section>;
}

const answered = ({ statuses }: BotPage) => { const told = statuses.filter(item => item.status); return told.length > 1 ? told.slice(0, 3).map(({ status, fetches }) => `${status} (${count(fetches)})`).join(", ") : told[0]?.status ?? ""; };
export function Pages({ pages, range }: { pages: BotPage[]; range: Range }) {
  return <Table label="Pages that bots fetched" head={[{ label: "Page" }, { label: "Fetched", num: true }, { label: "Change", num: true }, { label: "By" }, { label: "Answered with" }]}>
    {pages.map(page => <tr key={page.path}><td className={ui.breakAll}><span className={name.name}>{page.path && <LineTick value={page.path} name={page.path} />}<span className={name.words}>{page.path || "Other pages"}</span></span></td><td className={ui.num}>{count(page.fetches)}</td><td className={ui.num}><Delta range={range} value={page.fetches} previous={page.before} /></td><td className={ui.muted}>{list(page.bots.map(bot => bot.name))}</td><td className={ui.muted}>{answered(page)}</td></tr>)}
  </Table>;
}

/** What bots looked for in vain, what is there for them, and what those that answer and search have never seen. */
export function Missed({ pages, told }: { pages: BotPage[]; /** Whether the server says how a page was answered. */ told: boolean }) {
  return <Section title="Not found" hint="Bots expect these pages. Write them, or lead to the right one."><div className={ui.card}>{pages.length ? <ol className={ui.plainList}>{pages.map(page => <li key={page.path}><span className={ui.breakAll}>{page.path || "Other pages"}</span><b>{count(page.fetches)}</b></li>)}</ol>
    : <p className={ui.muted}>{told ? "Every page that a bot asked for was there." : "Your setup does not tell which pages were missing."}</p>}
    {pages.some(page => /\/llms\.txt$/.test(page.path)) && <p className={ui.hint}>/llms.txt is a short list of your most important pages, in plain text, for assistants.</p>}</div></Section>;
}
export function Files({ files }: { files: BotFile[] }) {
  return <Section title="Files for programs" hint="Who reads what you have for them."><div className={ui.card}><ol className={ui.plainList}>{files.map(file => <li key={file.id}><span>{file.name}<br /><span className={ui.hint}>{file.bots.length ? list(file.bots.map(bot => bot.name)) : "Nobody asked for it"}</span></span><b>{count(file.fetches)}</b></li>)}</ol></div></Section>;
}
export function Never({ never: { pages, of, sure } }: { never: NeverFetched }) {
  return <Section title="Never read by search or answers" hint="Pages that people opened in this period, and no such bot has ever fetched. An assistant cannot name what it has not read."><div className={ui.card}>{pages.length ? <><ol className={ui.plainList}>{pages.map(page => <li key={page.path}><span className={ui.breakAll}>{page.path}</span><b>{count(page.views)}</b></li>)}</ol>{of > pages.length && <p className={ui.hint}>And {count(of - pages.length)} more.</p>}</> : <p className={ui.muted}>Every page that people opened has been read.</p>}{!sure && pages.length > 0 && <p className={ui.hint}>Some may have been fetched among many others that have no line of their own here.</p>}</div></Section>;
}
