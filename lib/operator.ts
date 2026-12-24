import { checkEmail } from "./auth/rules.ts";
import { hosted, publicUrl } from "./core/env.ts";
import { DEMO, demoOpen, demoSays } from "./demo/open.ts";

/**
 * Who runs a hosted install, and the settings that only such an install has. Nothing in here is ever guessed: a name in the
 * terms that is not the right one is worse than a page that says it is not ready.
 */

export interface Subprocessor { name: string; country: string; purpose: string; /** The ground for handing data to a country outside the EEA. */ basis?: string }
export interface Operator { name: string; address: string; number?: string; vat?: string; law: string; email: string; region?: string; subprocessors: Subprocessor[]; backupDays: number }

/** A setting without the space around it. An empty one is one that is left out. */
const given = (value: string | undefined) => value?.trim() || undefined;
const isNone = (value: string | undefined) => /^\s*none\s*$/i.test(value ?? "");
/** A setting where "none" says that there is nothing to name. */
const known = (value: string | undefined) => (isNone(value) ? undefined : given(value));

/** The address that customers write to, also while something else is still missing. */
export function supportEmail(): string | undefined {
  try { return hosted() ? checkEmail(process.env.SUPPORT_EMAIL) : undefined; } catch { return undefined; }
}
/** A page that the operator shared so everybody can see real numbers. Only the path counts, so nobody is led away from here. */
const shared = () => given(process.env.EXAMPLE_LINK)?.match(/\/share\/[\w-]{8,100}(?=$|[?#])/)?.[0];
/** Where everybody can see what the reports look like, without an account: that page, or else the open demo. */
export const exampleLink = (): string | undefined => (hosted() ? shared() ?? (demoOpen() ? `/${DEMO}` : undefined) : undefined);
/** A page that says whether this service works. One that stands here would be gone together with the rest, so it needs a name of its own. */
export function statusPage(): string | undefined {
  try { const url = new URL(known(process.env.STATUS_URL) ?? ""); return hosted() && url.protocol === "https:" && url.host !== new URL(publicUrl()).host ? url.href : undefined; } catch { return undefined; }
}
/** How long the words of the maker may be. More than that nobody reads on a front page. */
export const LETTER = 2_000;
const written = () => known(process.env.OPERATOR_LETTER)?.replace(/\\n/g, "\n") ?? "";
/** What whoever makes this says about themselves, one text for each paragraph and in it one for each line. Nothing when they have written nothing, or too much. */
export const makersLetter = (): string[][] => (!hosted() || written().length > LETTER ? [] : written().split(/\n[^\S\n]*\n/).map(part => part.split("\n").map(line => line.trim()).filter(Boolean)).filter(part => part.length));
/** Settings of the public pages that are there and do nothing, one sentence for each. Nobody has to have them, so they keep nobody from signing up. */
export function pageProblems(): string[] {
  const problems: string[] = [], look = (value: string | undefined, works: unknown, text: string) => { if (hosted() && known(value) && !works) problems.push(text); };
  look(process.env.EXAMPLE_LINK, shared(), "EXAMPLE_LINK is left out. The address of a page that was shared here has /share/ in it.");
  look(process.env.DEMO, demoSays() !== undefined, "DEMO is left out. It has to be on or off.");
  look(process.env.STATUS_URL, statusPage(), "STATUS_URL is left out. It has to start with https:// and stand under another name than this service, because it is needed when this one does not answer.");
  look(process.env.OPERATOR_LETTER, makersLetter().length, `OPERATOR_LETTER is left out. It has ${written().length.toLocaleString("en")} letters, and there is room for ${LETTER.toLocaleString("en")}.`);
  return problems;
}
/** What follows a sentence about something that went wrong here: where the reason stands, or on a service whom to write to. */
export function whereToTurn(): string {
  const support = supportEmail();
  return hosted() ? `Try again in a moment.${support ? ` If it happens again, write to ${support}.` : ""}` : "The server log has the details.";
}
const days = (value: string | undefined) => (/^\d{1,4}$/.test(given(value) ?? "") ? Number(value) : undefined);
/** Name | Country | What for | Basis, with ";" between them. Nothing when one of them is written another way. */
function companies(value: string | undefined): Subprocessor[] | undefined {
  if (isNone(value)) return [];
  const rows = (value ?? "").split(";").filter(row => row.trim()).map(row => row.split("|").map(part => part.trim()));
  if (!rows.length || rows.some(row => row.length < 3 || row.length > 4 || row.slice(0, 3).some(part => !part))) return undefined;
  return rows.map(([name, country, purpose, basis]) => ({ name, country, purpose, ...(basis ? { basis } : {}) }));
}

/** Who runs this service, or null when a required part is missing. "none" comes back as left out. */
export function operator(): Operator | null {
  const name = known(process.env.OPERATOR_NAME), address = known(process.env.OPERATOR_ADDRESS), law = known(process.env.OPERATOR_LAW), email = supportEmail();
  const number = given(process.env.OPERATOR_NUMBER), vat = given(process.env.OPERATOR_VAT), region = given(process.env.DATA_REGION), subprocessors = companies(process.env.SUBPROCESSORS), backupDays = days(process.env.BACKUP_DAYS);
  if (!hosted() || !name || !address || !law || !email || !number || !vat || !region || !subprocessors || backupDays === undefined) return null;
  return { name, address, number: known(number), vat: known(vat), law, email, region: known(region), subprocessors, backupDays };
}

/** Where data can go without a ground of its own. */
const EEA = /^(?:the )?(?:EU|European Union|EEA|European Economic Area|Austria|Belgium|Bulgaria|Croatia|Cyprus|Czechia|Czech Republic|Denmark|Estonia|Finland|France|Germany|Greece|Hungary|Iceland|Ireland|Italy|Latvia|Liechtenstein|Lithuania|Luxembourg|Malta|Netherlands|Norway|Poland|Portugal|Romania|Slovakia|Slovenia|Spain|Sweden)$/i;

/** What still has to be set before strangers can sign up, one sentence for each. Empty for a self-hosted install. */
export function hostedProblems(): string[] {
  if (!hosted()) return [];
  const problems: string[] = [], look = (fine: unknown, text: string) => { if (!fine) problems.push(text); }, url = publicUrl(), { key, webhookSecret } = billingSettings();
  look(url, "Set PUBLIC_URL to the address people use, such as https://stats.example.com. Every link in a mail is made from it.");
  look(!url || url.startsWith("https://") || /^http:\/\/(localhost|[^/]+\.localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(url), "PUBLIC_URL has to start with https://, because people sign in there.");
  look((process.env.APP_SECRET ?? "").length >= 32, "Set APP_SECRET yourself, to at least 32 characters (openssl rand -hex 32), and keep a copy away from this server. Without it nobody can read what is stored encrypted.");
  look(given(process.env.SMTP_URL) && given(process.env.MAIL_FROM), "Set SMTP_URL and MAIL_FROM. Signing up, a new password and every message to customers go by mail.");
  look(known(process.env.OPERATOR_NAME), "Set OPERATOR_NAME to whoever runs this service, as it should stand in the terms.");
  look(known(process.env.OPERATOR_ADDRESS), "Set OPERATOR_ADDRESS to the postal address of whoever runs this service.");
  look(given(process.env.OPERATOR_NUMBER), "Set OPERATOR_NUMBER to the registration number of the company with the name of the register, or to none.");
  look(given(process.env.OPERATOR_VAT), "Set OPERATOR_VAT to the VAT number of the company, or to none.");
  look(known(process.env.OPERATOR_LAW), "Set OPERATOR_LAW to the country whose law applies, such as Sweden.");
  look(supportEmail(), "Set SUPPORT_EMAIL to the one address that customers write to, such as help@example.com.");
  look(given(process.env.DATA_REGION), "Set DATA_REGION to where the data and its backups are kept, such as Germany, or to none.");
  look(companies(process.env.SUBPROCESSORS), "Set SUBPROCESSORS to the companies that handle customers' data, each as Name | Country | What for, with ; between them, or to none.");
  const far = (companies(process.env.SUBPROCESSORS) ?? []).filter(({ country, basis }) => !basis && country.split(/[,/&]|\band\b/).some(one => one.trim() && !EEA.test(one.trim())));
  look(!far.length, `SUBPROCESSORS needs a fourth part for ${far.map(company => `${company.name} (${company.country})`).join(" and ")}: the ground for handing data to a country outside the European Economic Area, such as EU-US Data Privacy Framework. Inside it, the name of the country in English is enough.`);
  look(days(process.env.BACKUP_DAYS) !== undefined, "Set BACKUP_DAYS to the number of days after which deleted data is gone from your backups too. 0 means that there are none, and the terms then say so.");
  look(isNone(process.env.BILLING_STRIPE_KEY) || /^[sr]k_\w+$/.test(key ?? ""), "Set BILLING_STRIPE_KEY to your secret or restricted Stripe key, which starts with sk_ or rk_, or to none for a service without plans.");
  look(!key || webhookSecret?.startsWith("whsec_"), "Set BILLING_STRIPE_WEBHOOK_SECRET to the signing secret of your webhook endpoint in Stripe, which starts with whsec_.");
  look(["managed", "automatic", "off"].includes((given(process.env.BILLING_TAX) ?? "managed").toLowerCase()), "BILLING_TAX has to be managed, automatic or off.");
  look(["on", "off"].includes(signup()), "SIGNUP has to be on or off.");
  return problems;
}
const signup = () => (given(process.env.SIGNUP) ?? "on").toLowerCase();
/** Whether an account can be made at all, for whoever has a link. */
export const signupReady = () => hosted() && !hostedProblems().length;
/** Whether strangers can ask for such a link. With `SIGNUP=off` the operator keeps them out until everything has been tried, and lets in by hand whom they like. */
export const signupOpen = () => signupReady() && signup() === "on";

/** The operator's own Stripe account, where plans are paid. It has nothing to do with the Stripe that a customer connects to a site. */
export function billingSettings(): { key?: string; webhookSecret?: string; tax: "managed" | "automatic" | "off"; address: string } {
  const tax = given(process.env.BILLING_TAX)?.toLowerCase();
  return { key: known(process.env.BILLING_STRIPE_KEY), webhookSecret: known(process.env.BILLING_STRIPE_WEBHOOK_SECRET), tax: tax === "automatic" || tax === "off" ? tax : "managed", address: (given(process.env.BILLING_STRIPE_ADDRESS) ?? "https://api.stripe.com").replace(/\/+$/, "") };
}
/** Whether there are plans at all. Without them nobody has a limit. */
export function billingReady(): boolean { const { key, webhookSecret } = billingSettings(); return hosted() && !!key && !!webhookSecret; }

/** The address this server calls from, for customers who have to open a firewall for it. */
export const outgoingIp = (): string | undefined => known(process.env.OUTGOING_IP);
/** The site on this install that counts visits to the public pages. */
export const ownSite = (): string | undefined => known(process.env.OWN_SITE);
