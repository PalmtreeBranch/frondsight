"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Face } from "@/components/app/face";
import { ui, cx } from "@/components/app/ui";
import { clock, count, dateTime, flag, money, several } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { together } from "@/lib/insights/about.ts";
import type { LivePerson } from "@/lib/query/live.ts";
import styles from "./live.module.css";
import { nobody, since } from "./words.ts";

const FIRST = 12;
const uses = (person: LivePerson) => [person.device, person.browser].filter(Boolean).join(", ") || "Unknown device";
const cameFrom = ({ source, channel }: LivePerson) => (source ? `From ${source}` : channel);

/** Everybody who is here. Who has signed in goes by the name of the account, and all others by a made-up one. */
export function People({ people, visitors, at, narrowed, currency, onPick }: { people: LivePerson[]; currency: string; visitors: number; at: string; narrowed: boolean; onPick: (visit: string) => void }) {
  const [all, setAll] = useState(false), shown = all ? people : people.slice(0, FIRST), could = together(people);
  return <section className={cx(ui.card, ui.stack)} aria-label="Who is here">
    <h2 className={ui.cardTitle}>Who is here</h2>
    {could.people > 0 && <p className={ui.hint}>{could.people === 1 ? "One of them" : `${count(could.people)} of them`} could bring about {money(could.worth, currency)} in a year, by what others like them did.{could.people < people.length && " The rest have paid already, or nothing can be said of them."}</p>}
    {!people.length ? <p className={ui.hint}>{nobody(narrowed)}</p> : <ul className={styles.people}>{shown.map(person => <li key={person.id}><button type="button" className={styles.person} onClick={() => onPick(person.id)}>
      <Face look={person.look} size={32} />
      <span><b>{person.account?.name ?? person.name}</b><span>{person.country && flag(person.country)} {person.place}{person.chance && `, ${person.chance.score === 3 ? "may pay" : `${person.chance.name.toLowerCase()} to pay`}`}</span></span>
      <span><b title={person.page ?? undefined}>{person.page ?? "No page"}</b><span>{cameFrom(person)}</span></span>
      <span><b>{since(person.since, at)}</b><span>{uses(person)}</span></span>
    </button></li>)}</ul>}
    {people.length > FIRST && <div className={ui.row}><Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${count(people.length)}`}</Button></div>}
    {(all || people.length <= FIRST) && visitors > people.length && <p className={ui.hint}>These {count(people.length)} did something last. {count(visitors - people.length)} more are here.</p>}
  </section>;
}

/** One visitor, for as long as the page is narrowed to them. */
export function Person({ siteId, person, at, timezone, noun, currency, onBack }: { siteId: string; currency: string; person: LivePerson; at: string; timezone: string; noun: string; onBack: () => void }) {
  const search = useSearchParams(), here = Date.parse(at) - Date.parse(person.last) < 5 * 60_000, facts: [string, string][] = [
    [here ? "On" : "Left from", person.page ?? "No page"], ["Came", `${clock(person.since, timezone)}, ${cameFrom(person).toLowerCase()}`], ["Is in", person.place], ["Uses", [uses(person), person.os].filter(Boolean).join(", ")],
    ...(person.visits ? [["Visits", person.visits < 1_000 ? count(person.visits) : `${count(person.visits)} or more`] as [string, string]] : []), ["Pages", count(person.pages)], ["Events", count(person.events)], ...(here ? [] : [["Last seen", dateTime(person.last, timezone)] as [string, string]]),
    ...(person.chance ? [["To pay", `${person.chance.name}${person.chance.couldBring === null ? "" : `, could bring about ${money(person.chance.couldBring, currency)}`}`] as [string, string]] : []),
  ];
  return <section className={cx(ui.card, ui.stack, ui.aside)} aria-label="Visitor">
    <div className={styles.alone}><Face look={person.look} size={48} /><div className={ui.headText}><h2 className={ui.cardTitle}>{person.account?.name ?? person.name}</h2><span className={ui.hint}>{here ? `Here for ${since(person.since, at) === "Just came" ? "less than a minute" : since(person.since, at)}` : "This visit is over"}</span></div></div>
    <dl className={ui.facts}>{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    <p className={ui.hint}>{person.account ? `On this page they are also called ${person.name}.` : person.lasting ? "They agreed to be recognised, so the name stays the same on their next visit." : `A made-up name. Tomorrow they get another one, unless they sign in.`}</p>
    <div className={ui.row}><Link className={ui.link} href={carry(`/${siteId}/visits/${person.id}`, search)}>Open the visit</Link>{person.account && <Link className={ui.link} href={carry(`/${siteId}/accounts/${encodeURIComponent(person.account.id)}`, search)}>Open the {noun}</Link>}<Button variant="secondary" size="sm" onClick={onBack}>Back to everybody</Button></div>
    <span className={ui.unseen} role="status">{`Only ${person.name} is shown, with ${several(person.pages, "page")}.`}</span>
  </section>;
}

/** For an address with a visit that nobody knows. */
export const Gone = ({ onBack }: { onBack: () => void }) => <section className={cx(ui.card, ui.stack)} aria-label="Visitor"><h2 className={ui.cardTitle}>This visit is not there any more</h2><p className={ui.hint}>It may have been deleted, or it belongs to another site.</p><div><Button variant="secondary" size="sm" onClick={onBack}>Back to everybody</Button></div></section>;
