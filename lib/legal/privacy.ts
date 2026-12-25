import { googleReady } from "../auth/google.ts";
import { AGREEMENT_YEARS, ALONE_DAYS, CODE_MINUTES, GOOGLE_MINUTES, HISTORY_MONTHS, INVITE_DAYS, KNOWN_MONTHS, KNOWN_PEOPLE, LINK_HOURS, SESSION_DAYS, TRIALS_MONTHS } from "../billing/plans.ts";
import { publicUrl } from "../core/env.ts";
import { target } from "../domain/name.ts";
import { billingReady, billingSettings, ownSite } from "../operator.ts";
import { SHARE_DAYS } from "../share/links.ts";
import { facts, many } from "./facts.ts";
import { lines, mailTo, numbered, part, points, say, type Given, type Text, type Words } from "./shape.ts";

/** Why something may be kept, in the words of article 6 of the GDPR. */
const CONTRACT = "(Article 6(1)(b) of the GDPR)", LAW = "(Article 6(1)(c) of the GDPR)", INTEREST = "(Article 6(1)(f) of the GDPR)";
/** The operator writes these words, with a full stop or without. */
const stop = (text: string) => text.replace(/\.?$/, ".");
const kept = (what: Words, why: Words, ground: Words, long: Words, from?: Words) => lines({ What: what, "Where from": from, "What for": why, "On what ground": ground, "How long": long });

/**
 * What we know about people ourselves: visitors of the public pages, people with an account, people who were invited, and
 * whoever pays. What customers send us about their own visitors stands in the data processing agreement.
 */
export function privacy({ who, changed }: Given): Text {
  const f = facts(), paid = billingReady(), { tax } = billingSettings(), counted = !!ownSite(), google = googleReady(), place = publicUrl(), mail = mailTo(who.email), us = who.subprocessors;
  const dpa = { text: "data processing agreement", to: "/dpa" }, measures = { text: "Annex III", to: "/dpa#annex-3" }, stripe = { text: "stripe.com/privacy", to: "https://stripe.com/privacy" }, atGoogle = { text: "policies.google.com/privacy", to: "https://policies.google.com/privacy" };
  return {
    title: "Privacy",
    blocks: [`This page is about you, when you open these pages, have an account${paid ? ", are invited or pay" : " or are invited"}. It says what we know about you, what for, for how long, and who gets it. It is from ${changed}.`],
    parts: numbered([
      part("who", "Who is responsible",
        "We are:",
        lines({ Name: who.name, Address: who.address, "Registration number": who.number, "VAT number": who.vat, Email: [mail] }),
        say`Write to ${mail} about anything on this page.`),

      part("visitors", "If you visited a site that uses FrondSight",
        say`Other companies count the visits to their own sites with FrondSight. They decide what is counted and what for, and we handle it for them. Turn to that company when you want to know what it has about you, or have something deleted. If you write to us, we pass it on. The ${dpa} says what we handle for them and how we protect it.`),

      part("pages", "If you open these pages",
        kept(
          `Your browser sends us your IP address and says what kind of browser it is, as it does on every site.${counted ? " We also count the visit with FrondSight itself: the page, the site or the campaign you came from, the country, the region and the city, the kind of device, the browser and the system, and an id that is new every day." : ""}`,
          "The same reaches us when you open a page that somebody shared with you by a link, or a website that shows one of our widgets. There we note how often the page was opened and when the widget was last seen, and not by whom.",
          `To show you the page, and to turn away floods and attacks.${counted ? " The count tells us which pages are read." : ""}`,
          `Our legitimate interest in a service that runs${counted ? " and in knowing which pages help" : ""} ${INTEREST}.`,
          `Neither your IP address nor what you look for in the docs is written down. To turn away floods, the server keeps the address in its memory for a while, and loses it when it starts again.${counted ? ` Counted visits are deleted after ${many(HISTORY_MONTHS, "month")} at the latest. After that only totals by day are left, with nobody in them.` : ""}`),
        f.pages,
        `When a page that somebody shared with you asks for a password, your browser gets a cookie with the name frondsight_share once you typed the right one. It shows that you know the password, goes only to that page, and is gone after ${many(SHARE_DAYS, "day")}. It is needed for that and does nothing else.`,
        "When you choose how something looks, such as dark in place of light, or a globe in place of a map, your browser remembers it under a name that begins with frondsight. We do not see it.",
        counted && place && say`You can stay out of the count. Open ${{ text: `${place}/privacy?frondsight=ignore`, to: "/privacy?frondsight=ignore" }} once in the browser that you use, and it leaves you out from then on.`),

      part("account", "If you have an account",
        kept(
          "Your email address, your password as a hash from which nobody can read it, the number of a Google account that signs you in and since when it does, when you made the account and whether you have been here since, your workspaces with your role and your sites in each and since when, which of them you own, the order that you gave your sites and which one you opened last, which apps you connected and which keys you made, what you allowed them, when they were last used and how often, which payment providers you connected, which history you brought along, which notes you wrote, which sources of notes you added, which links to the numbers of a site you made, which addresses for messages you added, whether you get alerts and summaries, at what hour and about which sites you want the numbers of the day before, how you last looked at each site, such as the period, the open list and the order of a table, and up to which version you have read what is new.",
          "To sign you in, to show you what you may see, to let you go on where you stopped, and to write to you about your workspace. Alerts and summaries can be switched off on the page of your account.",
          `The contract, when you use the service for a business of your own ${CONTRACT}. When you use it for the company you work for, our legitimate interest and that of your company in letting its people in ${INTEREST}.`,
          `Until you delete your account. When you are in no workspace any more, we delete it after ${many(ALONE_DAYS, "day")}.${paid ? " When we delete your only workspace because it has no plan, your account goes with it." : ""}`),
        `The links and digits that we send for signing up, for signing in, for a new password, for a new address or to ask whether it is you work for ${many(LINK_HOURS, "hour")} at most. With each we keep what you had said until then, such as your website and where you were going, how often its digits were tried, a hash of what the browser that asked was given, and the number of a Google account that you came with. Then we delete all of it. If you did not finish signing up, or if somebody else typed your address there, it is deleted with them. Until then we need it to find out whether it was you, which is our legitimate interest ${INTEREST}.`,
        google && say`If you sign in with Google, it tells us your email address and the number that it has for you. We ask it for nothing else, and keep only the number. Google learns that you sign in here and when, and is responsible for that itself. Its own notice is at ${atGoogle}.`,
        "These cookies are needed for your account. Each does what is written here and nothing else, and there is no other:",
        points(
          `When you sign in, your browser gets a cookie with the name frondsight_session. It holds the id of your account, and keeps you signed in until you sign out or have opened no page for ${many(SESSION_DAYS, "day")}.`,
          `With it comes a cookie with the name frondsight_known, for ${many(KNOWN_MONTHS, "month")}. It holds how you signed in, which the page then shows you the next time, and the addresses of the last ${KNOWN_PEOPLE} people who signed in with this browser, as hashes that only we can make. So we know your browser again, and nobody can lock you out by typing wrong passwords for your address somewhere else.`,
          `When you ask for a mail to sign in with, your browser gets a cookie with the name frondsight_ask, for ${many(CODE_MINUTES, "minute")}. It holds the address that you typed, the website that you named and where you were going${google ? ", and the number of a Google account that you came with" : ""}. It lets the six digits in that mail count in this browser and nowhere else.`,
          google && `When you go to Google to sign in, your browser gets a cookie with the name frondsight_google, for ${many(GOOGLE_MINUTES, "minute")}. It shows that it was you who went there, and holds the website that you named and where you were going. Once you are back, it holds the address and the number of your Google account, until you have shown that the account here is yours.`),
        "If you switch on messages for a device, we keep its name, the address that the maker of its browser gave us, and when it last took a message. The maker carries the messages. It sees when one comes and how large it is, and not what it says. All of it is deleted when you take the device away, sign out there, set a new password or delete your account.",
        `When you stop a kind of mail by the link in it, we keep a hash of your address with the site and the kind, so that no more come. It is made with a key that only we have, and the address cannot be read from it. This is our legitimate interest in not writing to you against your will ${INTEREST}. It is deleted with the site.`,
        "Your browser also keeps the sums of the overview that you opened last, for when there is no network, and which address for messages it was given. Both go when you sign out, and we do not see them.",
        "If you connect Google Search Console by signing in with Google, we keep the permission that Google gives us, encrypted, and read the search terms of the property you chose for your workspace. We use nothing else of your Google account, and what we do with it follows the Google API Services User Data Policy, including its Limited Use requirements. The permission ends when you disconnect, and when you leave the workspace.",
        !!target() && "If you enter a name of your own for a site, such as stats.example.com, we keep the name and that you entered it, for as long as the site has it and a week longer. We get a certificate for that name from Let's Encrypt. Everybody can look up which names have a certificate, so choose one that gives nothing away.",
        "The admins of your workspace see your email address, your role and which sites you are in for. Editors choose who gets the messages of a site, and for that they see the address of everybody who may open it. On a site, whoever is in for every site reads your address next to what you wrote or made there, and an editor of that site reads it next to what you connected. If you own the workspace, everybody in it reads your address when they are told whom to ask. Whoever you invite reads it in the invitation."),

      part("invited", "If somebody invites you",
        kept(
          "Your email address, the workspace, the role and the sites you would have, the page that the invitation leads to, and who invites you.",
          "To send you the invitation, and to let you in.",
          `Our legitimate interest and that of whoever invites you in working together ${INTEREST}.`,
          `${many(INVITE_DAYS, "day")}, or until you answer. If you accept, it becomes your account.`,
          "From an admin of that workspace. The invitation says who it is.")),

      part("agreement", "If you accept the contract for your company",
        kept(
          "The name, the country, the address and the registration number of the company, your email address, when you accepted, and the texts that you accepted.",
          "To be able to show who agreed to what.",
          `Our legitimate interest in having proof of the contract ${INTEREST}.`,
          `As long as the workspace exists, and ${many(AGREEMENT_YEARS, "year")} after it was deleted. So this stays when you delete your account.`),
        paid && `For the trial we also keep a hash of your email address. It is made with a key that only we have, and the address cannot be read from it. It is there so that everybody gets one trial, which is our legitimate interest ${INTEREST}. It is deleted after ${many(TRIALS_MONTHS, "month")}, and stays that long when you delete your account.`),

      paid && part("billing", "If you pay",
        kept(
          `We keep which plan you have, until when it runs, whether it is paid, and the number under which Stripe knows you. Stripe gets your email address and the id of your workspace from us, and from you what you type at checkout, such as your name, ${tax === "automatic" ? "the address for the invoice, the VAT number" : "your country"} and the way you pay. We can look that up at Stripe, but we do not see the whole number of a card.`,
          "To take the payment, to give you the plan, and to keep our books.",
          `The contract ${CONTRACT}, or our legitimate interest in being paid when you pay for a company you work for ${INTEREST}. For invoices, the law on bookkeeping ${LAW}.`,
          "What we keep ourselves goes with the workspace. Invoices stay at Stripe and in our books for as long as the law on bookkeeping asks."),
        tax === "managed" ? say`Stripe is the seller and is responsible for what it knows about you as the buyer. You can ask Stripe to delete it, and your plan then ends. Its own notice is at ${stripe}.`
          : say`Stripe is also responsible itself for part of what it does with this. Its own notice is at ${stripe}.`),

      part("support", "If you write to us",
        kept(
          "Your address, what you write, and what we answer. Help in the app begins the mail with the names and ids of your workspace and the site, the kind of page that was open and the version, and you see that before you send it. When you ask for something to be done, also a note of what it was, how we made sure that it was you, and what we did.",
          "To help you, and to be able to show later what was asked and done.",
          `The contract ${CONTRACT}, or our legitimate interest in answering whoever writes to us and in showing what we did ${INTEREST}.`,
          "As long as we need it for your question, for others that follow from it, and to show what was done.")),

      part("running", "What we need to keep the service running",
        "All of this rests on our legitimate interest in a service that runs and in deleting what we have to delete:",
        lines({
          "Notes to ourselves": "When something needs one of us, such as a mail that could not be delivered, the server writes a note and mails it to us. It can name a workspace or an email address. The server deletes its note 90 days later, and we keep the mail for as long as the matter needs it.",
          "The log": "The server writes down what fails, and those notes. It leaves out IP addresses and whatever stands after a question mark in the address of a page. New lines push out the old ones.",
          "Suspending": "If we suspend a workspace, the reason is kept with it until it is open again.",
          "Deleted things": `When an account, a site or a workspace has been deleted, we keep its random id and the day for ${many(who.backupDays + 7, "day")}. ${who.backupDays ? "If we have to go back to a backup in that time, we can delete it again." : "That way we can see that it is gone."}`,
          ...(who.backupDays && { Backups: `What was deleted is gone from our backups after at most ${many(who.backupDays, "day")}.` }),
        })),

      part("recipients", "Who gets it",
        us.length ? "These companies handle data for us, and may use it for nothing else:" : `No other company handles this data for us${paid ? ", apart from Stripe" : ""}.`,
        us.length > 0 && { list: us.map(({ name, country, purpose, basis }) => ({ label: name, words: [purpose, `Country: ${country}`, ...(basis ? [`Ground for handing data to this country: ${basis}`] : [])].map(stop).join(" ") })) },
        us.some(company => company.basis) && say`A ground is named where data goes to a country outside the European Economic Area. Write to ${mail} if you want a copy of it.`,
        paid && "Stripe takes the payments. It handles data in other countries too, also outside the European Economic Area, and its own notice says on what ground.",
        "An app that you connect, such as Claude, gets what you tick, for the sites that you pick.",
        google && "If you sign in with Google, Google learns that you do and when.",
        "If you switch on messages for a device, Apple, Google, Mozilla or Microsoft carry them to it, whichever made its browser. They cannot read them.",
        !!target() && "If you enter a name of your own for a site, Let's Encrypt gets that name to make the certificate for it, and nothing about you or your visitors.",
        "Authorities get what a law makes us hand over.",
        "We sell nothing of this and use it for no advertising.",
        f.region),

      part("rights", "What you can ask for",
        say`Write to ${mail}, and we:`,
        points("tell you what we have about you, and give you a copy", "correct what is wrong", "delete it", "use it only for certain things while something is unclear", "give you what you gave us, or hand it to somebody else, as a file"),
        "The law gives us a month to answer, and it costs you nothing.",
        "You can do some of it yourself: on the page of your account you change your address and delete the account. If you are the only admin of a workspace, make somebody else an admin first, or delete the workspace.",
        "If you think that we break the law, you can complain to a data protection authority. You can take the one where you live, where you work, or where it happened."),

      part("object", "Your right to object", say`Where this page names a legitimate interest, you can object at any time, for reasons that have to do with your situation. Write to ${mail}. We then stop, unless we have reasons that weigh more, or need the data for a claim in court.`),

      part("must", "What you have to give, and what decides about you",
        `Without an email address there is no account, and without the name and the country of a company there is no contract.${paid ? " Without what Stripe asks for at checkout there is no plan." : ""} Everything else is up to you.`,
        "No computer here judges you as a person. What happens by itself, such as deleting an account that is in no workspace, follows from the dates on this page and in the terms."),

      part("protection", "How we protect it", say`In the same way as the data that we handle for our customers. ${measures} of the ${dpa} lists the measures.`),

      part("changes", "When this page changes", "The date at the top says when its words last changed. Before a change that matters, we write to the admins of all workspaces."),
    ]),
  };
}
