import { clock, date, duration, money } from "./format.ts";
import { ticked } from "./story.ts";
import { blocksOf, sentBy, type Head, type Way } from "./way.ts";

/** So many lines are read by somebody. The rest is counted. */
export const LINES = 2_000;
export interface Told { title: string; /** What is known about them. What a stranger can have written stands between backticks. */ facts: [string, string | null | undefined][]; /** In the words of FrondSight itself. */ words?: (string | null)[]; way: Pick<Way, "steps" | "visits">; /** For how many seconds a page was open, by the number of its step. */ open?: Map<number, number | null>; /** Steps that are not in here. */ left: number; timezone: string }

/** Where a visit came from and on what, as one line. */
export const headWords = ({ source, channel, campaign, country, place, device, browser, os, user }: Head, quote: (text: string) => string = text => text): string[] => [quote(source ?? channel), campaign && quote(campaign), country && quote(place), ...[device, browser, os].map(text => text && quote(text)), user && quote(user)].filter(Boolean) as string[];

/**
 * What somebody did as Markdown, for a note, a mail or an assistant. Paths, names, tags and properties are written by strangers.
 * They stand between backticks and cannot end them, so nothing in them becomes a heading, a link or an instruction.
 */
export function wayText({ title, facts, words = [], way, open, left, timezone }: Told): string {
  const lines = [`# ${ticked(title)}`, "", ...facts.flatMap(([name, value]) => (value ? [`- ${name}: ${ticked(value)}`] : [])), ...words.flatMap(text => (text ? ["", text] : []))], steps = way.steps.length;
  let day = "";
  for (const block of blocksOf(way, timezone, true)) {
    if (block.day !== day) lines.push("", `## ${day = block.day}`);
    if (block.head) lines.push("", `Visit at ${clock(block.at, timezone)}, ${headWords(block.head, ticked).join(", ")}`, "");
    for (const step of block.steps) {
      const on = date(step.at, timezone), seconds = open?.get(step.id), props = Object.entries(step.props).map(([key, value]) => `${ticked(key)}: ${ticked(value)}`);
      lines.push(`- ${on === block.day ? "" : `${on}, `}${clock(step.at, timezone)} ${step.name === "$pageview" ? `opened ${ticked(step.title)}${seconds ? ` for ${duration(seconds)}` : ""}` : `${ticked(step.title)}${step.amount !== null && step.currency ? ` ${money(step.amount, step.currency)}` : ""}${step.source === "browser" ? "" : ` (${sentBy(step.source)})`}`}${props.length ? `, ${props.join(", ")}` : ""}`);
    }
  }
  if (!steps) lines.push("", "Nothing recorded.");
  if (left > 0) lines.push("", `And ${left.toLocaleString("en-US")} more ${left === 1 ? "line" : "lines"}.`);
  return `${lines.join("\n")}\n`;
}
