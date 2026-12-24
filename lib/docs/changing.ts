/**
 * What a program can change over HTTP: an example, and a sentence for every field of the answer. The fields that go in come from
 * the list of changes itself. The pages of the API and its description for programs are made from this, and a test sends each example.
 */
import { free, group, maybe, sometimes, text, yes, type Fields } from "./answers.ts";

export interface Changing { /** For the list of all addresses. */ about: string; /** What else to read, as Markdown. */ more: string; send: Record<string, unknown>; answer: Fields; given: Record<string, unknown> }

const DRY = sometimes(yes("True when it was only tried, with `dry`.")), GUIDE = "[Alerts and summaries](../alerts.md#from-a-program)", ID = "6f22e18d-5ecb-4574-b065-12a7159ee084", SEGMENTS = "[Segments](../filters.md#segments)", NORDICS = { country: ["SE", "NO", "DK", "FI"] };
export const CHANGES: Record<string, Changing> = {
  save_alert: {
    about: "Adds an alert or changes one, so that a script can run again.", more: `${GUIDE} has the other changes.`,
    send: { name: "Large payments", kind: "payment", conditions: { from: 500 }, text: "{{account}} paid {{amount}}." },
    answer: {
      id: maybe(text("The alert. Null for a new one that was only tried.")), added: sometimes(yes("True for a new one, false for one that was changed.")), name: text("Its name."), rule: text("What it looks for, in words."), enabled: yes("Whether it is switched on."),
      open: sometimes(text("Its page.")), dry: DRY, would: sometimes(text("With `dry`: `add` or `change`.")),
    },
    given: { id: ID, added: true, name: "Large payments", rule: "Every payment from EUR 500", enabled: true, open: `https://analytics.example.com/your-site-id/alerts/${ID}` },
  },
  switch_alert: {
    about: "Pauses an alert, or lets it go on.", more: `${GUIDE} has the other changes.`, send: { name: "Large payments", on: false },
    answer: { id: text("The alert."), name: text("Its name."), enabled: yes("Whether it is switched on now."), changed: yes("False when it was like that already."), dry: DRY }, given: { id: ID, name: "Large payments", enabled: false, changed: true },
  },
  delete_alert: {
    about: "Deletes an alert. What it has sent stays in the list of messages.", more: `${GUIDE} has the other changes.`, send: { name: "Large payments" },
    answer: { id: text("The alert."), name: text("Its name."), deleted: yes("False when it was only tried."), dry: DRY }, given: { id: ID, name: "Large payments", deleted: true },
  },
  save_weekly: {
    about: "Switches the summary of each week and of each month on or off.", more: "[Summaries](../alerts.md#summaries) says what stands in them.", send: { week: true, month: false },
    answer: { week: yes("Whether the summary of each week comes."), month: yes("Whether the summary of each month comes."), dry: DRY }, given: { week: true, month: false },
  },
  save_segment: {
    about: "Keeps filters under a name, or changes a segment that is there.", more: `${SEGMENTS} says what one is for, and [Filters](../api.md#filters) how each filter is written.`, send: { name: "Nordics", filters: NORDICS },
    answer: { segment: group("As it is kept, or as it would be with `dry`.", { id: text("Its id. Every report with filters takes it as `segment`, and the name as well."), name: text("Its name."), filters: free("Its filters.") }) },
    given: { segment: { id: ID, name: "Nordics", filters: NORDICS } },
  },
  delete_segment: {
    about: "Deletes a segment, for everybody who can open the site.", more: `${SEGMENTS} says what one is for.`, send: { segment: "Nordics" },
    answer: { deleted: group("Which one it was, or would be with `dry`.", { id: text("Its id."), name: text("Its name.") }) }, given: { deleted: { id: ID, name: "Nordics" } },
  },
};
