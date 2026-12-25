import { googleReady } from "../auth/google.ts";
import { CODE_MINUTES, COLLECT_DAYS, HISTORY_MONTHS, KEEP_DAYS } from "../billing/plans.ts";
import { billingReady } from "../operator.ts";
import { clauses } from "./clauses.ts";
import { facts, many, NO_BACKUPS, NOTICE_DAYS } from "./facts.ts";
import { day, lines, mailTo, part, points, say, type Block, type Given, type Part, type Text } from "./shape.ts";

const annex = (number: string, title: string, blocks: Parameters<typeof part>[2][], parts?: Part[]): Part => ({ ...part(`annex-${number === "IV" ? 4 : number.length}`, title, ...blocks), number: `ANNEX ${number}`, parts });
/** A list with a heading of its own. */
const about = (id: string, title: string, ...items: Parameters<typeof points>) => part(id, title, points(...items));

/**
 * The agreement under article 28 of the GDPR: the clauses of the Commission, which nobody may change, and the four annexes
 * they leave open. The annexes say what the code does and nothing else, so whoever changes what is kept, or how it is
 * protected, changes them too.
 */
export function dpa({ who, party, at, changed }: Given): Text {
  const f = facts(), paid = billingReady(), google = googleReady(), mail = mailTo(who.email), us = who.subprocessors;
  const terms = { text: "terms of service", to: "/terms" }, privacy = { text: "Privacy", to: "/privacy" }, companies = { text: "Annex IV", to: "#annex-4" }, measures = { text: "Annex III", to: "#annex-3" };
  const stripe = "Stripe takes the payments for our plans, and gets nothing from your sites for that. Your own account at Stripe, or at another payment provider that you connect, is a contract between you and that company.";
  const signed = party ? `accepted online by ${party.acceptedBy} on ${day(at)}` : "accepted online on the day of signing up";
  return {
    title: "Data processing agreement",
    blocks: [
      say`This agreement is between ${who.name}, which runs this service, and ${party ? party.company : "the company that accepts it when it signs up"}. It belongs to the ${terms}. It is from ${changed}.`,
      "It is about personal data that we handle for you: what your sites, your servers, your database and your payment providers tell us about your visitors and customers. In the clauses you are the controller, and we are the processor.",
      "The clauses are the standard contractual clauses of the European Commission for controllers and processors, from its Implementing Decision (EU) 2021/915 of 4 June 2021, word for word. Four annexes fill them in: who we both are, what we handle, how we protect it, and which companies help us.",
    ],
    parts: [
      part("use", "How the clauses are used here", points(
        "Clauses 1, 8 and 9 follow the General Data Protection Regulation, (EU) 2016/679.",
        "Clause 5 is part of the agreement, so others can join it.",
        say`In clause 7.7 you give us a general permission for other companies that handle data for us. We write to your admins at least ${many(NOTICE_DAYS, "day")} before a new one begins. If you object, write to ${mail}.`,
        us.length > 0 && say`${companies} names the country of each company, and the ground when data goes to a country outside the European Economic Area. By accepting this agreement you let it go there.`,
        say`Your instructions in clause 7.1 are this agreement, what you set in the app, and what you send us or let us read. Send others to ${mail}.`,
        "When you let somebody see data, such as people you invite, a Slack, Discord or Teams channel, a web address of yours, a phone, or an assistant you connect, that is your decision. They work for you and not for us.",
        "Where this part or the terms say something else than the clauses, the clauses count.")),
      ...clauses,

      annex("I", "List of parties", [
        "Controller(s):",
        party ? lines({
          Name: party.company, Address: [party.address, party.country].filter(Boolean).join(", "), "Registration number": party.number,
          "Contact person’s name, position and contact details": `${party.acceptedBy}, an admin of the workspace`, "Signature and accession date": signed,
        }) : lines({
          Name: "the company that is named when somebody signs up", Address: "the one that an admin gives us", "Contact person’s name, position and contact details": "whoever accepts this agreement for the company, an admin of the workspace", "Signature and accession date": signed,
        }),
        party && !party.address && "An admin can add the address on the Data tab of the workspace.",
        "Processor(s):",
        lines({ Name: who.name, Address: who.address, "Registration number": who.number, "Contact person’s name, position and contact details": [mail], "Signature and accession date": party ? `${day(at)}, by offering this agreement on our site` : "the same day, by offering this agreement on our site" }),
      ]),

      annex("II", "Description of the processing", [], [
        about("people", "Categories of data subjects whose personal data is processed",
          "visitors of the sites that you count with FrondSight",
          "people who use your products, and people who work for your customers",
          "people who become a lead of yours, or who buy from you",
          "people your own database tells us about, if you connect it"),
        part("kinds", "Categories of personal data processed",
          lines({
            Visits: "The time, the path of each page, the name of your site, the site a visitor came from, campaign tags and the kind of ad click, the country, the region and the city, worked out from the IP address with a file on our own server, the kind of device, the browser and the system. An id for the visitor that is new every day. An id that stays, only for visitors who agreed to it and when you tell us so. If you name several domains for it, it is the same on all of them. If you switched it on and the visitor agreed, the id of the click on an ad, for 90 days. Which person and which account a visit belongs to, once your site says who is signed in.",
            Events: "What you track: a name, an id, a time, a page, an amount with its currency, and up to 30 properties that you choose. What the script counts by itself, if you switch that on: the site and the page that a link led to, and the names of files and forms. From its visit, the country, the kind of device and how the visitor found you. The visit, the person and the account that it belongs to.",
            Accounts: "The id that you give a customer, the properties that you send with it, when it was made, when it was seen first and last, how it found you (the site or the campaign, and the page where it arrived), the country, the region, the kind of device, the browser, the system and the name of your site from the visit that brought it, and whether you leave it out of your reports. How likely it is to pay, in five steps, with up to three signs for and against it, where you switch that on. It is worked out from what your other customers did before they paid, and nothing is decided by it.",
            People: "The id that you give a person, the account that they belong to, the properties that you send, and when they were seen first and last.",
            Leads: "An id, the kind, the time, the page, a status, properties that you choose, how it found you (the site or the campaign, and the page where it arrived), and the visit, the person and the account that it belongs to.",
            "From your payment providers": "If you connect Stripe, Polar, Paddle, Dodo Payments, Creem, WooCommerce or Shopify: payments, refunds and subscriptions: amounts, currencies, times, the names of plans and products, how often and how many, discounts, the status, whether a payment was the first one, a renewal or a change, and the ids of the customer, the payment and the subscription. Which customer there is which account of yours. The number under which a purchase began, as a hash and for three days, so that the payment finds the visit it came from. What else they send along, such as names and email addresses, is not stored.",
            "From your own database": "The columns that you pick, stored as events, accounts, leads or subscriptions. While you set it up, we also read the names of tables and columns and some values, to suggest what fits and to show you a row. Those are not stored.",
            "Totals by day": "Those that stay when visits become too old, unless you switch that off, and those of a large site, so that long periods open quickly: how many visitors, visits, page views and events a day had, and how many of them each page, source, country, device, browser, system and event. On a day with fewer than ten visitors the country, device, browser and system are left out. They are sums, and say nothing about a single person.",
            "History from another tool": "If you bring it along: how many visitors, visits, page views and bounces there were on each day, and on each page, from each source and country, and with each device, browser, system and event. They are sums, and say nothing about a single person.",
            Notes: "What somebody of yours writes about a day, with a link if they like. If you connect them: the titles of your releases and commits, the entries of the feeds that you follow, and links to posts on other sites that name you. We do not store who wrote these, nor the words of a post. Which sites have sent you visitors, so that a new one can be told.",
            "Ad spend": "Days, channel, campaign and amount, and how often an ad was shown and clicked. There is nothing about people in it.",
            "Search terms": "If you connect Google Search Console: how often Google showed your site and how often it was clicked, by term, page, country, device and day. They are sums, and Google does not say who typed what. A copy is kept for a day at most.",
            Alerts: "Which rule went off, when and for which account, what the message said and where it went. The words are deleted after 30 days. That it was sent, and where to, is deleted after 90 days.",
            "Marks of what you erased": "A hash of each erased id, so that the same person does not come back with the next event or the next read of your database.",
            "What you set up": "Names of sites, campaigns, links, funnels and rules, how your database and your payment providers are read, and what went wrong there last. Domains that send something and are not on your list, and the names of properties that were left out, with how often that happened on a day. Pages, countries, hosts and IP addresses that you do not want counted, and how many visits that left out. Filters that you give a name, with the values that you chose, such as a country or a plan. Apart from those addresses there is nothing about people in it unless you write it there.",
            "In memory only": "The IP address, which is also looked up in a file on our own server, the text with which a browser describes itself, the time zone and the width of the window. They are used to work out the id for the day, the place and the kind of device, to leave out what you do not want counted, to tell whether a bot is the one that it says it is, and to turn away floods. They are not stored.",
          }),
          say`What we keep about the people who sign in to FrondSight for you, we keep in our own responsibility. It stands on the page ${privacy}.`),
        part("sensitive", "Sensitive data processed (if applicable) and applied restrictions or safeguards that fully take into consideration the nature of the data and the risks involved, such as for instance strict purpose limitation, access restrictions (including access only for staff having followed specialised training), keeping a record of access to the data, restrictions for onward transfers or additional security measures",
          say`None. The service is not made for such data, and the ${terms} ask you to send none. There are no safeguards for it beyond those in ${measures}. If some arrives by mistake, erase it in the app or write to ${mail}.`),
        part("nature", "Nature of the processing",
          `We collect data from your sites, servers, database and payment providers, sort and store it, tie visits to accounts, work out reports, and show them to the people and assistants that you let in, and as sums to whoever opens a link or a website that you put them on. We send the alerts and summaries that you switch on.${paid ? " Our mails about your plan name a few sums, such as the visits in a trial or the event that took up most of a month." : ""} We ${who.backupDays ? "back the data up, and delete it" : "delete the data"} when its time is over.`),
        part("purpose", "Purpose(s) for which the personal data is processed on behalf of the controller",
          "To show you how your sites and products are found, used and paid for. We use the data for nothing else. We do not tie it to the data of other customers, show nobody advertising because of it, and do not sell it."),
        part("duration", "Duration of the processing",
          "We handle data for as long as your workspace exists.",
          `${f.history} Every event with an amount counts as a payment here. People who have not been seen for that long, and have no events left, are deleted too. Ad spend, alerts and what you set up go when you delete them, and at the latest with the site. When you disconnect your database, we keep how it was read, in case you connect it again.`,
          paid && `When a trial or a plan is over and no other one begins, we go on collecting for ${many(COLLECT_DAYS, "day")} and delete the workspace after ${KEEP_DAYS}.`,
          `${f.deleting} ${f.backups} When a workspace has been deleted, we confirm it to its admins by email.`,
          "The marks of what you erased stay until the site is deleted."),
        part("companies", "For processing by (sub-) processors, also specify subject matter, nature and duration of the processing",
          us.length ? say`${companies} says what each company does. It does so for as long as this agreement lasts${who.backupDays ? ", and until deleted data is gone from the backups" : ""}.` : f.companies),
      ]),

      annex("III", "Technical and organisational measures including technical and organisational measures to ensure the security of the data", [], [
        about("ids", "Ids in place of names, and encryption",
          "The daily id of a visitor is a hash of the site, the IP address and the browser with a random value. That value is new every day, is deleted after two days and is in no backup. Without it the id cannot be worked out again from an address.",
          "Everybody reaches the service over HTTPS. We read your database and your payment providers over encrypted connections only.",
          "The address of your database, the keys of your payment providers, of your ad account at Meta, of Google Search Console and of a tool that your history comes from, the secrets of their webhooks, and the addresses of your channels, programs and devices for messages are encrypted before they are stored (AES-256-GCM). The key for that is kept outside of the database.",
          "Passwords are stored as scrypt hashes. API keys, links in mails and the tokens of connected apps are stored as SHA-256 hashes."),
        about("access", "Who gets at the data",
          `Everybody signs in with ${google ? "" : "either "}a password of at least 10 characters${google ? "," : " or"} a link or six digits by email that work once and for ${many(CODE_MINUTES, "minute")}${google ? ", or their account at Google" : ""}. The number of tries is limited, and a new password ends all other sessions.`,
          "People see only the workspaces that they are in. Every page, every action and every answer checks that anew.",
          "Everybody is in for all sites of a workspace, or only for those that an admin chose. Admins can change everything, editors can change sites but cannot delete what was counted there, and viewers can only read. A connected assistant and a key do what was ticked for them, on the sites that were ticked, and never more than whoever let them in. An assistant can never delete the numbers of a site or send them elsewhere.",
          "The people who run the service get at the data only on the server itself. The app has no page for them that shows it.",
          "We take data over from your database as a user without rights of its own to change anything there, in transactions that can only read. At your payment providers we look up payments and subscriptions, and the code has no way to change any of them. When you connect Creem or Shopify, it adds the address to which they send their messages, and it takes that away when you disconnect."),
        about("running", `Keeping it running${who.backupDays ? ", and bringing it back" : ""}`,
          who.backupDays ? "There is a full backup every week and a partial one every day. Backups are encrypted and kept apart from the server." : NO_BACKUPS,
          who.backupDays > 0 && "When we have to go back to a backup, we delete again what you deleted or erased since, before anybody gets in.",
          `The server tells us when the disk fills up${who.backupDays ? ", and when a backup is late" : ""}.`,
          "Limits for each IP address and each customer keep one of them from slowing down all the others."),
        about("less", "Keeping little, and only for a time",
          "IP addresses and the full text with which a browser describes itself are not stored. Of what stands after the question mark in the address of a page, only campaign tags and the kind of ad click are kept, and the id of that click where you switched it on and the visitor agreed.",
          "A browser that sends the signal Global Privacy Control never gets an id that stays.",
          "Properties are left out when they look like an email address or a phone number, have a name such as email or message, or are longer than 255 characters. An id that looks like an email address, a phone number or an IP address is refused. Ids in the paths of pages are replaced. This is a safety net and not a guarantee.",
          "Names, email addresses and card details are not taken over from your payment providers. From your database we store only the columns that you pick.",
          `Visits and events are deleted after the time that you choose, and after ${many(HISTORY_MONTHS, "month")} at the latest, as soon as the whole day is that old. After that only totals by day are left, unless you switch those off.`,
          "The server keeps no list of the requests it answers. Its error logs hold no IP addresses, and new lines push out the old ones."),
        about("checked", "How this is checked",
          "The code is public, and so are its tests. Some of them open pages, start actions and ask the API as a stranger, and fail when that stranger gets anything."),
        about("help", "Helping you with your duties",
          "An admin can see what is stored about an account, download the data of a site, and erase an account, a person or a visitor by their id. Your server can erase them too, with a key. Alerts and summaries that were sent stay where they were sent. Here their words go after 30 days, and at once when you erase the account, the person or the visitor that they are about.",
          "A visitor who has no id from you, and none that stays, is somebody new every day. The app cannot find their visits, and after two days nobody can say any more which ones were theirs.",
          "A visitor who agreed to an id that stays can take that back. Your site tells the script, on each domain that you named for it, and it deletes the id in their browser. If the visits that were counted under that id have to go as well, read the id before it is deleted, and erase the visitor with it. What your server or a payment provider told us about an account stays there.",
          "When somebody asks us instead of you, we pass it on to your admins and do not answer in your place.",
          "When we find a breach, we write to the admins of every workspace that it concerns, by email and without undue delay. We say what happened, whose data it is about and how much, what may follow from it, what we have done, and whom to ask. What we do not know yet follows as soon as we know it.",
          say`For an impact assessment, an audit or a question from an authority, write to ${mail}.`),
        us.length > 0 && about("others", "The companies in Annex IV",
          "They may use the data for what the list says, and for nothing else. You do not have to turn to any of them. Ask us, and we see to it that they help."),
      ].filter(Boolean) as Part[]),

      annex("IV", "List of sub-processors", us.length ? [
        "The controller has authorised the use of the following sub-processors:",
        ...us.flatMap(({ name, country, purpose, basis }): Block[] => [lines({ Name: name, Country: country, "Description of the processing": purpose, "Ground for handing data to this country": basis })]),
        say`We give you the address of each company and a person to turn to there. Write to ${mail}.`,
        paid && stripe,
      ] : [
        "There are none. No other company handles this data for us.",
        paid && stripe,
      ]),
    ],
  };
}
