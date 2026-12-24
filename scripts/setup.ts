import { text as readAll } from "node:stream/consumers";
import { publicUrl } from "../lib/core/env.ts";
import { target } from "../lib/domain/name.ts";
import { tryCompany } from "../lib/launch/company.ts";
import { type Found } from "../lib/launch/found.ts";
import { tryFront } from "../lib/launch/front.ts";
import { tryGoogle } from "../lib/launch/google.ts";
import { tryMail } from "../lib/launch/mail.ts";
import { leadsHere, mailLines } from "../lib/launch/names.ts";
import { tryStorage } from "../lib/launch/storage.ts";
import { tryStripe } from "../lib/launch/stripe.ts";
import { printable } from "../lib/operator-notes.ts";
import { hostedProblems, pageProblems } from "../lib/operator.ts";

/**
 * Tries the settings of a service, one part at a time. deploy/hosted/service.sh asks the questions, writes the answers into .env
 * and runs this in the app's container, so every check goes out the same way as the service does. No database is needed for it.
 *
 * What it prints is for people, but for two kinds of lines that the script takes for itself: "set NAME=value" for a setting that
 * turned out to be otherwise, and "offer what value" for something that it can propose. It ends with 1 when something is wrong.
 */
const host = () => new URL(publicUrl()).hostname, sender = () => /<([^<>]+)>\s*$/.exec(process.env.MAIL_FROM ?? "")?.[1] ?? process.env.MAIL_FROM?.trim() ?? "";
const CHECKS: Record<string, (words: string[]) => Promise<Found & { offers?: [string, string][] }>> = {
  /** `own` are the addresses of this server, the first one that of IPv4. */
  address: own => leadsHere(host(), own),
  /** The name that the records of customers lead to. */
  async names(own) {
    const name = target(), said = process.env.OWN_DOMAIN_TARGET?.trim() ?? "";
    if (!name && said && !/^(off|none|no|false|0)$/i.test(said)) return { fine: false, text: [`Nobody on the internet finds "${said}", so no customer could add a name. Take one such as names.example.net, or off.`] };
    if (!name) return { fine: true, text: ["Customers cannot add names of their own, because OWN_DOMAIN_TARGET is off."] };
    const found = await leadsHere(name, own); return found.fine ? { fine: true, text: [`The names of customers lead to ${name}, and that leads here.`] } : found;
  },
  /** Whether it answers there. With "wait", a first certificate gets two minutes to arrive. */
  front: ([own, wait]) => tryFront(host(), own, wait ? { patience: 120_000 } : {}),
  /** The address that others see when this server calls them. */
  async ip() {
    const answer = await fetch("https://checkip.amazonaws.com", { signal: AbortSignal.timeout(10_000) }).then(response => response.text()).catch(() => ""), ip = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s*$/.exec(answer)?.[1];
    return ip ? { fine: true, text: [], offers: [["ip", ip]] } : { fine: false, text: ["checkip.amazonaws.com did not say it."] };
  },
  /** What goes to pgBackRest, from "docker compose config", because the app itself never gets these. In there a $ stands twice. */
  async storage() {
    const { services } = JSON.parse(await readAll(process.stdin)), env: Record<string, string> = services.backup.environment, of = (name: string) => (env[`PGBACKREST_REPO1_${name}`] ?? "").replaceAll("$$", "$");
    return tryStorage({ endpoint: of("S3_ENDPOINT"), region: of("S3_REGION"), bucket: of("S3_BUCKET"), key: of("S3_KEY"), secret: of("S3_KEY_SECRET"), folder: of("PATH"), style: of("S3_URI_STYLE") === "host" ? "host" : "path" });
  },
  async mail([to]) { const found = await tryMail(to); return { ...found, offers: [...(found.begin ? [["begin", found.begin] as [string, string]] : []), ...(found.ports?.length ? [["port", String(found.ports[0])] as [string, string]] : [])] }; },
  /** What others see of the domain that mails come from. With "verified", somebody has said that the sender's page calls it so. */
  lines: ([verified]) => mailLines(sender(), verified === "verified"),
  company: () => tryCompany(),
  async stripe() { const found = await tryStripe(); return { ...found, offers: found.test ? [["key", "test"]] : [] }; },
  google: () => tryGoogle(),
  /** What still keeps customers out. */
  async missing() { const text = hostedProblems(); return { fine: !text.length, text }; },
  /** What the public pages leave out, because there is a mistake in it. */
  async pages() { const text = pageProblems(); return { fine: !text.length, text }; },
};

const [name, ...words] = process.argv.slice(2), check = CHECKS[name];
if (!check) { console.error(`There is no check called "${name}". There is ${Object.keys(CHECKS).join(", ")}.`); process.exit(2); }
const { fine, text, set = {}, ask = [], offers = [] } = await check(words);
if (ask.length) offers.push(["ask", ask.join(" ")]);
// Much of it others have written, such as a line of the DNS or the answer of a storage. With a break in it, what follows would be a line
// of its own, and the script would take it for one of the two kinds that it obeys. The space in front of a line is ours.
const print = (line: string) => console.log(`${/^ */.exec(line)![0]}${printable(line)}`);
for (const line of text) print(line);
for (const [setting, value] of Object.entries(set)) print(`set ${setting}=${value}`);
for (const [what, value] of offers) print(`offer ${what} ${value}`);
process.exitCode = fine ? 0 : 1;
