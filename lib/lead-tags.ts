import { OWN_NAME, scriptTag } from "./snippet.ts";

/**
 * The places where somebody can ask for something, and the piece of code that counts it there. One attribute is enough: the
 * script knows by itself whether it is on a form, on a link, or around a calendar.
 */
export interface LeadTag { key: string; label: string; /** What such a lead is often called. */ kind: string; file: string; language: string; hint: string; /** Said below the code: words, code, words, and so on. */ note?: (kind: string) => string[]; code: (kind: string, origin: string, siteId: string, /** The script comes from a name of the site's own. */ own?: boolean) => string }
const html = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const mark = (kind: string) => `data-frondsight-lead="${html(kind)}"`;
/** Text inside a script on a page. The end of a tag in it would end the script. */
const quoted = (text: string) => JSON.stringify(text).replaceAll("<", "\\u003c");

export const LEAD_TAGS: LeadTag[] = [
  {
    key: "form", label: "A form on your site", kind: "Demo request", file: "Your form", language: "html", hint: "Counts when the form is sent. What somebody writes in it never leaves your page.",
    note: kind => ["If your own code checks the answers before it saves them, leave the attribute out and call ", `frondsight("lead", ${JSON.stringify(kind)})`, " once they are saved. Otherwise a form with a mistake in it counts too."],
    code: kind => `<form ${mark(kind)}>\n  ...\n</form>`,
  },
  { key: "phone", label: "A phone number, an email link or a button", kind: "Call", file: "Your link", language: "html", hint: "Counts when it is tapped. A tap is not a call yet, so expect more of them than of calls.", code: kind => `<a href="tel:+4681234567" ${mark(kind)}>Call us</a>` },
  {
    key: "embed", label: "A calendar or form from another service", kind: "Demo booked", file: "Around what the service gave you", language: "html", hint: "For Calendly, Cal.com, HubSpot, Typeform and Tally. Counts when a time is booked or the form is sent, and not when it is only opened.",
    note: () => ["When a button opens the calendar in a window on top of your page, leave the button alone, because it would count every look at the calendar. Choose All of these, by themselves instead. On a page of its own at the other service, no script of yours can see what happens."],
    code: kind => `<div ${mark(kind)}>\n  <!-- the code from Calendly, Cal.com, HubSpot, Typeform or Tally -->\n</div>`,
  },
  { key: "page", label: "A thank-you page", kind: "Demo request", file: "The thank-you page", language: "html", hint: "For every other form or calendar that sends people to a page of yours when they are done.", code: kind => `<script>\n  frondsight("lead", ${quoted(kind)});\n</script>` },
  { key: "all", label: "All of these, by themselves", kind: "", file: "The script on your site", language: "html", hint: "Phone numbers and email links count as Phone and Email, and the calendars and forms of the services above as Booking and Form. Forms of your own still need their attribute, because a search box is a form too.", code: (_, origin, siteId, own) => scriptTag(origin, siteId, ` data-track="leads"${own ? ` ${OWN_NAME[0]}="${OWN_NAME[1]}"` : ""}`) },
];

/** How a lead is followed until it pays, also when that happens weeks later and on another computer. */
export const leadTrail = (kind: string, noun: string): { form: string; server: string } => ({
  form: `<form ${mark(kind)}>\n  <input type="hidden" name="frondsight_visit">\n  ...\n</form>`,
  server: `// When the form has been saved
analytics.lead({ id: request.id, kind: ${JSON.stringify(kind)}, visit: form.frondsight_visit });

// When you know which ${noun} it became
analytics.lead({ id: request.id, status: "won", accountId: ${noun === "organization" ? "org" : /^[a-z]+$/.test(noun) ? noun : "account"}.id });`,
});
