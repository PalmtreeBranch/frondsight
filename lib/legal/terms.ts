import { googleReady } from "../auth/google.ts";
import { AGREEMENT_YEARS, CEILING, COLLECT_DAYS, KEEP_DAYS, plans, WARN_DAYS } from "../billing/plans.ts";
import { publicUrl } from "../core/env.ts";
import { billingReady, billingSettings } from "../operator.ts";
import { facts, many, NO_BACKUPS, NOTICE_DAYS, word } from "./facts.ts";
import { day, lines, mailTo, numbered, part, points, say, type Given, type Text } from "./shape.ts";

const euro = (amount: number) => `€${amount.toLocaleString("en")}`;

/**
 * The contract with a customer. It is our own draft in plain English, and docs/service.md lists what a lawyer has to decide.
 * Every sentence has to be true of the code, for every value that the settings can have.
 */
export function terms({ who, party, at, changed }: Given): Text {
  const f = facts(), paid = billingReady(), { tax } = billingSettings(), google = googleReady(), place = publicUrl(), mail = mailTo(who.email);
  const dpa = { text: "data processing agreement", to: "/dpa" }, privacy = { text: "Privacy", to: "/privacy" }, after = { text: "What happens after the end", to: "#after" };
  return {
    title: "Terms of service",
    blocks: [`These terms are for FrondSight as a service${place ? ` at ${new URL(place).host}` : ""}. They are from ${changed}.`],
    parts: numbered([
      part("parties", "Who the contract is with",
        "This is a contract between you and us. We are:",
        lines({ Name: who.name, Address: who.address, "Registration number": who.number, "VAT number": who.vat, Email: [mail] }),
        party ? "You are:" : "You are the company that is named when somebody signs up.",
        party && lines({ Company: party.company, Country: party.country, Address: party.address, "Registration number": party.number, "Accepted by": `${party.acceptedBy}, on ${day(at)}` }),
        `Whoever signs up says that they may act for that company. ${f.business}`,
        "The contract is about one workspace. For another one you accept the terms again.",
        say`It consists of these terms and the ${dpa}. When the two say different things about personal data that we handle for you, the data processing agreement counts.`,
        "It runs until your workspace is deleted."),

      part("service", "What you get",
        "FrondSight counts the visits to your sites, ties them to your customers, and shows in its reports where customers come from, what they do and what they pay. What it can do is what you find in the app. We go on changing it, and now and then something goes away.",
        `Your workspace holds your sites and your people${paid ? ", and it has one plan" : ""}. ${f.room} Other things have limits too, such as databases, keys and alerts. The app tells you when you reach one.`,
        "We work to keep the service running, but we do not promise that it is there at every moment.",
        `${f.blocked} As a guard against floods, what comes far too fast from one IP address, such as a large office, or for your whole workspace, is turned away. Use the reports to make decisions, and not as your books.`,
        "The code of FrondSight is public and has licences of its own. This contract does not change them."),

      part("team", "You and your team",
        `Whoever signs up owns your workspace and is its first admin. Admins can invite others and change everything. Editors change sites and their settings. They have no say over people${paid ? " or the plan" : ""}, and cannot delete a site or what was counted there. Viewers can only read. ${f.people} Nobody can remove the owner, who can hand the workspace over to another admin.`,
        "Keep passwords and keys to yourselves, and write to us at once when somebody else may have got hold of one.",
        "Remove people who leave you. The app then lists the keys, links and addresses for messages that they made, and you choose which of them end. What you keep goes on in your name, such as a key that one of your servers uses. Connections to payments, databases and ad accounts belong to the site and stay.",
        "You see to it that everybody in your workspace keeps to these terms."),

      paid && part("trial", "The trial",
        `${f.trial} ${f.trialEnds} ${f.trialOnce}`,
        f.trialRoom,
        f.trialPlan),

      paid && part("prices", "Plans and prices",
        { head: ["Events a month", "A month", "A year"], rows: plans.map(plan => [plan.events.toLocaleString("en"), euro(plan.month), euro(plan.year)]) },
        f.vat,
        `${f.counted} ${f.free} ${f.month} ${f.bots}`,
        f.past,
        `${f.over} ${f.ceiling} ${f.launch}`,
        `What the script on your site sends is turned away as soon as all your events together reach that number. What comes with a key or from your database is measured without the events of the script, so nobody can push it out with made-up visits. For it the limit stays at ${word(CEILING)} times your plan, also after a launch. Payments still have some room when a month is full.`,
        f.size,
        `${f.slowed} ${f.gaps}`,
        "A plan keeps the price and the number of events that it was bought with. When our prices change, the new ones count for plans that are bought after that.",
        say`If the largest plan is too small for you, write to ${mail}. What we then agree on counts before this list.`),
      !paid && part("prices", "What it costs", `${f.price} ${f.over}`),

      paid && part("paying", "Paying",
        f.seller,
        tax === "managed" && "Stripe adds the VAT, sends you receipts and invoices, and answers questions about a payment. The sale is between you and Stripe, and the service is between you and us. You can also see and change your plan in your account at Link. If you ask Stripe to delete your data there, your plan ends.",
        tax === "automatic" && "The VAT is worked out from the address and the VAT number that you give at checkout.",
        "The first payment is taken when the plan begins, and each further one at the start of its month or year.",
        f.invoices,
        `${f.renews} We do not write to you before that.`,
        `${f.change} When more is left than the new one costs, the rest counts towards your next payments, also those of a later plan. It is not paid out. During the trial a change costs nothing. When a payment is open, pay it first. When you have cancelled, take that back first.`,
        `${f.failed} If it is still open then, the plan ends, and the open invoice with it. If you dispute a payment at your bank, the plan ends at once.`),

      part("leaving", "Cancelling and leaving",
        f.leave,
        paid && `${f.cancel} An admin does both on the Plan tab. If a payment is open when you cancel, the plan ends at once, and the open invoice with it.`,
        paid && `${f.refund}${tax === "managed" ? " Stripe can still pay something back by its own rules. Its help pages for that are at support.link.com." : ""}`,
        `An admin can delete a site or the whole workspace on the Data tab. ${f.deleting} ${f.backups} When a workspace has been deleted, we confirm it to its admins by email.`,
        paid && "When you delete your workspace, its plan ends with it. Nothing more is charged, and what is left of the time you have paid for is not paid back.",
        say`If you cannot sign in any more, write to ${mail}.`),

      paid && part("after", "What happens after the end",
        "When a trial or a plan is over and no other one begins, this happens:",
        lines({
          "At once": "The reports close for everybody. Admins can still choose a plan, download the data and delete it. We go on collecting, so nothing is missing if you come back soon.",
          [`After ${many(COLLECT_DAYS, "day")}`]: "We stop collecting. What your sites and your servers send from then on is turned away, and we no longer read your database and your payment providers.",
          [`After ${many(KEEP_DAYS, "day")}`]: `We delete the workspace with all its sites and their data. We write to the admins at least ${many(WARN_DAYS, "day")} before.`,
          ...(who.backupDays && { [`At most ${many(who.backupDays, "day")} after that`]: "The data is gone from our backups too." }),
        }),
        "Choose a plan before the data is deleted, and your reports open again. What was turned away in between stays missing.",
        `A workspace that begins without a trial shows and collects nothing until it has a plan. Without one it is deleted after ${many(KEEP_DAYS, "day")} as well.`),

      part("moving", "Taking your data with you",
        `${f.export}${paid ? " The download also works while the reports are closed." : ""} Download what you want to keep before you delete a site or the workspace, because it is closed from then on.`,
        "The files hold JSON lines, which most databases and tools can read. There is one for each of these: events, visits, users, accounts, leads, subscriptions, changes of subscriptions, customers at payment providers, ad spend, campaign links, campaigns, channel rules, funnels, alerts, sent alerts, saved filters, names of events, notes, where notes come from, bots that fetched your pages, what was left out, imports, imported figures, how your own database is read, and the settings of the site.",
        "Two things are not in them: what is secret, such as keys and the address of your database, and what only the service itself needs, such as how far a table was read, how many events were counted, and the marks of what you erased.",
        "Moving to another service costs nothing here, and you do not have to tell us before."),

      part("data", "Your data",
        "What your sites, your servers, your database and your payment providers tell us stays yours. We use it to provide the service to you, and for nothing else. We do not sell it, and no other customer sees it.",
        "You decide what is sent. So you see to it that you may send it, that the people it is about are told, and that they have agreed where the law asks for that.",
        `Send ids and no names. Leave out email addresses, phone numbers, free text, and anything about health, beliefs or other things that the law protects specially. ${f.mistakes}`,
        f.history,
        say`How we handle personal data for you stands in the ${dpa}. What we keep about the people who use FrondSight stands on the page ${privacy}.`),

      part("rules", "What is not allowed",
        "Do not use the service to:",
        points("break the law or the rights of somebody else", "send us data that you may not pass on", "get at what belongs to another customer", "flood the service or disturb others who use it", paid && "get more than one trial"),
        `When a workspace does one of these things, or puts the service or other customers at risk, we can suspend it. Its reports then close, and nothing more is collected. We write to the admins and say why.${paid ? " We also cancel the plan, at the end of the time you have paid for." : ""}`,
        say`Admins of a suspended workspace can still download the data and delete it. If you think that we are wrong, write to ${mail}.`,
        paid && say`The days under "${after}" count for a suspended workspace too.`),

      part("trouble", "When something goes wrong",
        say`Write to ${mail}. We answer by email.`,
        who.backupDays ? "We back up the data every day, so that we can bring the service back after a failure. What was stored shortly before the failure can be lost then. The backups are not there to bring back a single thing that you deleted." : NO_BACKUPS,
        "If one of us harms the other by breaking this contract, on purpose or through carelessness, they pay for the damage, within these limits:",
        points(
          paid && "For all damage in one year together, we pay at most as much as you paid for the service in the twelve months before it.",
          `${paid ? "As long as you have paid nothing" : "Because you pay nothing"}, we pay only for damage that we caused on purpose or through gross negligence.`,
          "We do not pay for profit that you did not make, or for decisions that you took because of a report."),
        "No limit holds for damage that was caused on purpose or through gross negligence, for harm to somebody's life or health, or where the law does not allow one. The rights of the people whose data we handle stay as they are."),

      part("changes", "When these terms change",
        `We write to all admins at least ${many(NOTICE_DAYS, "day")} before these terms or the data processing agreement change. If you do not agree, ${paid ? "cancel your plan or delete your workspace before that day, and the old text counts to the end" : "delete your workspace before that day"}. If you stay, the new text counts from that day on.`,
        `We keep the text that you accepted for as long as your workspace exists, and for ${many(AGREEMENT_YEARS, "year")} after it was deleted. While it exists, an admin can read and download the text on the Data tab.`),

      part("signup", "How the contract is made",
        `You give us your email address and open the link that we send there${google ? ", or you sign in with Google" : ""}. You choose a password${google ? ", unless you came with Google" : ""}, name your company and its country, and tick the box that accepts these terms and the data processing agreement. If you have an account already, you begin with the company. When you then press the button, the contract is made. Until that moment you can correct everything.`,
        "The contract is in English. We store the text that you accepted, together with the company, the person and the time."),

      part("law", "Law and courts",
        `The law of ${who.law} applies, and the courts there decide. Write to us before you go to court, so that we can try to sort it out.`,
        "If one sentence of this contract does not hold, the others still do."),

      part("contact", "How to reach us",
        say`Write to ${mail}, in English. The address is there for customers, for authorities and for everybody else. If you think that somebody breaks the law with this service, tell us there what you have seen and where.`),
    ]),
  };
}
