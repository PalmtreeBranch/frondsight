"use client";
import Link from "next/link";
import { useId, type Ref } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { count, date } from "@/lib/format.ts";
import { describeAddress, readAddress, type Address } from "@/lib/sync/address.ts";
import type { SourceCheck } from "@/lib/sync/check.ts";
import { READER } from "@/lib/sync/mapping.ts";
import { Notice } from "./notice";
import { cx, ui } from "./ui";

/** The parts of the form for a database that only a service shows. There the customer pastes the address, and on an install of one's own it stands in .env. */

export function understand(text: string): { address?: Address; wrong?: string } { try { return { address: readAddress(text) }; } catch (error) { return { wrong: (error as Error).message }; } }
/** User, host, port and name of the database, without the password. */
export const placeText = (text: string) => { const { address } = understand(text); return address && describeAddress(address); };
/** Whether both lead to the same database, whoever signs in. */
export const sameDatabase = (a = "", b = "") => a.slice(a.lastIndexOf("@")) === b.slice(b.lastIndexOf("@"));
/** What to call it. Many providers give every database the same name, or one made of letters and digits. */
export function titleOf(text: string): string {
  const { database = "" } = understand(text).address ?? {}, words = database.replace(/[_-]+/g, " ").trim();
  return !words || /^(postgres|neondb|railway|defaultdb|app|db|database|d[a-z0-9]{12,})$/i.test(words) ? "Production database" : `${words.charAt(0).toUpperCase()}${words.slice(1)}`.slice(0, 60);
}

const PLACES = [
  ["Supabase", "Press Connect at the top of the project and take the session pooler, because the direct connection usually needs IPv6. Then put the password of the database where the address leaves room for it."],
  ["Neon", "Press Connect and copy the connection string, with or without pooling."],
  ["Railway", "Turn on Public Access under Settings, Networking. Then copy DATABASE_PUBLIC_URL from the variables. DATABASE_URL only works inside Railway."],
  ["Render", "Open the database, press Connect, and take the external address."],
  ["DigitalOcean", "On the Overview page, under Connection Details, choose Public network and then Connection string."],
  ["Heroku", "The command heroku pg:credentials:url DATABASE shows it. A user that can only read takes a Standard plan or a larger one."],
  ["Amazon RDS", "Put it together yourself. The endpoint and the port stand under Connectivity & security, and the name of the database under Configuration. The database has to be publicly accessible."],
  ["Google Cloud SQL", "Put it together yourself, from the public IP address of the instance, a user and the name of the database."],
  ["Your own server", "Put it together yourself. Postgres has to offer SSL and take connections from outside."],
];

/** Where the database is. What stands here stays in the browser until something is asked of the database, and is only stored with Connect. */
export function AddressField({ value, onChange, kept, ip, error, input }: { value: string; onChange: (value: string) => void; /** The one that is stored already, without its password. */ kept: string | null; /** Where the service calls from. */ ip?: string; error?: string; input: Ref<HTMLInputElement> }) {
  const id = useId(), { address, wrong } = understand(value);
  return <>
    <PasswordField ref={input} label={kept ? "New address" : "Address of your database"} value={value} onChange={event => onChange(event.target.value)} placeholder="postgres://user:password@db.example.com:5432/app" autoComplete="off" spellCheck={false} required={!kept} aria-invalid={error && error === wrong ? true : undefined} aria-describedby={error ? id : undefined}
      description={address ? `Signs in as ${address.user} at ${address.host}, port ${address.port}, to the database ${address.database}.` : kept ? `Leave this empty to go on with ${kept}.` : "Your provider may call it the connection string."} />
    {error && <Alert id={id} tone="danger" title={error} />}
    <details><summary className={ui.link}>Where to find it</summary><ul className={cx(ui.bullets, ui.hint)}>{PLACES.map(([name, text]) => <li key={name}><span className={ui.legend}>{name}.</span> {text}</li>)}</ul></details>
    {ip && <p className={ui.hint}>If only some addresses may connect to your database, let <span className={ui.code}>{ip}</span> through.</p>}
    <ul className={cx(ui.bullets, ui.hint)} style={{ paddingTop: 0 }}>
      <li>Any user will do to look at the tables, also a new one without any rights. Nothing is copied or stored by that.</li>
      <li>With the preview comes the SQL for a user that can read what you picked, and nothing else.</li>
      <li>Only the address of a user like that is stored. It is encrypted, and its password is never shown again.</li>
    </ul>
  </>;
}

/** The user that the SQL makes. Its password is made in this browser, and leaves it only as a part of the address. */
export interface NewUser { made: string; /** It was not there when the SQL was first shown, so it has the password from the SQL. */ ours: boolean; /** The password of one that was there before, as somebody remembers it. */ typed: string; /** Nobody remembers it, so the SQL gives it the new one. */ renew: boolean }
/** Whether that user has a password that only the customer knows. */
export const hasOwn = (check: SourceCheck, user: NewUser) => !!check.reader && !user.ours && !user.renew;

/** An address is only stored for a user who can do nothing but read. This is the way to one. */
export function ReaderSteps({ check, grants, user, onChange }: { check: SourceCheck; grants: string; user: NewUser; onChange: (user: NewUser) => void }) {
  const there = !!check.reader && !user.ours, sql = `${grants.replace("CHANGE_ME", user.made)}${there && user.renew ? `\n\n-- Gives the user that is there already a new password.\nalter role "${READER}" password '${user.made}';` : ""}`;
  return <div className={cx(ui.card, ui.stack)}>
    <div><h3 className={ui.cardTitle}>Give it a user that can only read</h3><p className={ui.hint}>You signed in as {check.user}, who could also change your data. The address of such a user is never stored.</p></div>
    <ol className={ui.bullets}>
      <li>Run this as the owner of your database, in the SQL editor of your provider or with psql.<CodeBlock language="sql" filename="SQL" maxLines={12} code={sql} /></li>
      {there ? <li>{user.renew ? "Once that has run, press Check this user." : `${READER} is there already and keeps its password. Give that here, then press Check this user.`}
          {!user.renew && <PasswordField label={`Password of ${READER}`} value={user.typed} onChange={event => onChange({ ...user, typed: event.target.value })} autoComplete="off" required />}
          <Checkbox label="Nobody knows it any more" description={`Then the SQL gives it a new one. Whatever else signs in as ${READER} needs the new one too.`} checked={user.renew} onCheckedChange={on => onChange({ ...user, renew: on === true })} /></li>
        : <li>Press Check the new user. Its address is put together here, with the password from the SQL, which was made in your browser.</li>}
    </ol>
    <details><summary className={ui.link}>Your provider does not let you make a user with SQL?</summary><p className={ui.hint}>Heroku and a few others make users only on their own pages, or with a command of their own. Make one there and call it {READER}. Then run the SQL from the first line with grant on, press Change next to the address above, and paste the address of that user.</p></details>
  </div>;
}

/** More happened before the workspace was made than it has room for. The oldest comes first, so without a later start the newest of it would be missing. */
export function Beginning({ past, from, plan = "", onStart }: { past?: SourceCheck["past"]; /** The day from which events and leads are read now. */ from: string | null; /** Where a plan is chosen. */ plan?: string; onStart: (day: string | null) => void }) {
  const day = (at: string) => date(at, "UTC");
  if (!past) return from && <Notice title={`Events and leads are read from ${day(from)} on`} action={<Button variant="secondary" size="sm" onClick={() => onStart(null)}>Read all of them</Button>}>What happened before that day is left out.</Notice>;
  return <Notice tone="warning" title="There is more history here than room for it" action={past.since && <Button variant="secondary" size="sm" onClick={() => onStart(past.since!)}>Start on {day(past.since)}</Button>}>
    Your workspace has room for {count(past.room)} more events and leads from before it was made. The oldest come first, so the newest of them would be missing. {past.since && "Start later, or connect it as it is. "}With <Link className={ui.link} href={plan}>a larger plan</Link>, what was left out is read by itself.</Notice>;
}
