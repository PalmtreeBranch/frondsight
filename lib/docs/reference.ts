/**
 * The page of every report and of every address that takes data, as Markdown. The settings come from the list of reports, the
 * sentences from `answers.ts` and `sending.ts`, and the answers from the made-up site, so nothing here can fall behind.
 */
import { RIGHTS } from "../auth/roles.ts";
import { everyChange, everyReport } from "../reports/all.ts";
import type { Report } from "../reports/registry.ts";
import { wants } from "../reports/rights.ts";
import type { Change } from "../reports/types.ts";
import { ANSWERS, PARTS, type Field, type Fields } from "./answers.ts";
import { askedWith } from "./asking.ts";
import { CHANGES } from "./changing.ts";
import { PLACE_CHANGES, PLACES } from "./workspace.ts";
import given from "./examples.json" with { type: "json" };
import { TAKES } from "./sending.ts";
import { tidy } from "./tidy.ts";

const ADDRESS = "https://analytics.example.com", EXAMPLES: Record<string, { ask: Record<string, string>; answer: unknown }> = { ...given as object, ...Object.fromEntries(Object.entries(PLACES).map(([name, { ask, given: answer }]) => [name, { ask, answer }])) };
const SAID = { ...ANSWERS, ...PLACES }, CHANGED = { ...CHANGES, ...PLACE_CHANGES };
/** Under which heading the addresses that take data stand in the list, and those that change something. */
export const SEND = "Send data", CHANGE = "Change something";
export interface ReferenceSheet { path: string; name: string; about: string; part: string; description: string; source: string; text: string }

const code = (word: string) => `\`${word}\``, codes = (words: readonly string[]) => words.map(code).join(", ");
/** The sentences of a report were written for assistants, who know its fields and settings. Here a name of one looks like a name, and what is only meant for them is left out. */
function marked(text: string, names: readonly string[]): string {
  return text.replace(" Start here.", "").replace(", so say it that way", "").split(/(\[\{.*?\}\]|\["[^\]]*"\]|\{(?:[^{}]|\{[^{}]*\})*\}|"\w+":(?:"[^"]*"|\w+)|\w+:<[^>]+>|"[^"\s]+")/).map((part, i) => {
    if (i % 2) return code(part.replace(/^"(.*)"$/, "$1"));
    return part.replace(/(?<=[.] )[a-z_]+(?=: )/g, code).replace(/\b(?:page|event|channel)=(?:\/[\w/]*)?/g, said => code(`filter.${said}`)).replace(/\b[a-z]+(?:_[a-z]+)+\b/g, code).replace(/(?<![`\w.])(?<!\b(?:the|an?|another|what|which) )(?!what is\b)([a-z]\w*)(?= (?:is|says|holds|means|lists|counts|sums|marks|has)\b)|(?<=\bvalue of )[a-z]\w*|(?<![`\w.])[a-z]+[A-Z]\w*|(?<=, )[a-z]+(?= that it )/g, word => (names.includes(word) ? code(word) : word));
  }).join("");
}
/** What can be chosen for a setting, such as `training` for the class of a bot. */
const valuesIn = ({ properties }: Report["input"]): string[] => Object.values(properties as Record<string, Schema>).flatMap(({ enum: all }) => all ?? []);
const namesIn = (fields: Fields): string[] => Object.entries(fields).flatMap(([name, { of }]) => [name, ...(of ? namesIn(of) : [])]);

/** What stands in brackets behind a field. */
const kindOf = ({ kind, each, empty, sometimes, needed }: Field) => [each ? `list of ${{ number: "numbers", text: "texts", day: "days", moment: "moments" }[each as string] ?? each}` : kind, ...(empty ? ["or null"] : [])].join(" ") + (needed ? ", needed" : sometimes ? ", not always there" : "");
/** Every field with its sentence, and those inside of it below. What was told before in another group only says where, so that a page does not say everything three times. */
function told(fields: Fields, inset = "", seen: { where: string; of: Fields }[] = [{ where: "", of: fields }]): string[] {
  return Object.entries(fields).flatMap(([name, field]) => {
    const line = `${inset}- ${code(name)} (${kindOf(field)}): ${field.says}`, { of } = field; if (!of) return [line];
    let own = Object.keys(of); const known: string[] = [];
    for (;;) {
      const twin = seen.map(one => ({ where: one.where, same: own.filter(key => one.of[key] === of[key]) })).reduce((best, one) => (one.same.length > best.same.length ? one : best), { where: "", same: [] as string[] });
      if (twin.same.length < 4) break;
      own = own.filter(key => !twin.same.includes(key)); const where = twin.where ? `in ${code(twin.where)}` : "above";
      known.push(`${inset}  - ${!own.length && !known.length ? `The same fields as ${where}` : `${codes(twin.same)}: as ${where}`}.`);
    }
    seen.push({ where: name, of });
    return [line, ...told(Object.fromEntries(own.map(key => [key, of[key]])), `${inset}  `, seen), ...known];
  });
}

interface Schema { type?: string; enum?: string[]; description?: string; minimum?: number; maximum?: number; minItems?: number; maxItems?: number; items?: { enum?: string[]; properties?: Record<string, Schema> } }
/** Settings that many reports share, in words for a person. */
const COMMON: Record<string, (schema: Schema) => string> = {
  range: ({ enum: all }) => `${codes(all!)}. Left out, it is the last 30 days. [What each one means](../reports.md#periods).`,
  from: () => "The first day, such as `2026-12-01`, or a moment with its time zone, such as `2026-12-01T09:00:00Z`. It goes together with `to`, and `range` is passed over then.", to: () => "The last day, which is counted too, or the moment at which the period is over.",
  versus: () => "What the period is held against: `before` for the one right before it, which is also the default, `year` for the same days a year earlier, or `none`.",
  per: ({ enum: all }) => `How much time one entry of \`series\` stands for: ${codes(all!)}. Left out, it is what fits the period.`,
  credit: ({ enum: all }) => `[Which visit gets the credit](../attribution.md#which-visit-gets-the-credit) when several led to one signup or payment: ${codes(all!)}. Left out, it is \`first\`.`,
  segment: () => "The name or the id of a [segment](../filters.md#segments), which is a set of filters that somebody here gave a name. With filters beside it, both have to fit.",
  timezone: () => "Where the days of the period begin and end, for this question alone, such as `America/New_York`. Left out, it is the time zone of the site.",
  fields: () => "Only these [fields of each row](../api.md#fewer-fields-and-more-rows), with commas between them, such as `value,visitors`. Left out, all of them come.",
  goal: () => "The name of an event. Everybody who did it is counted beside signups and payments, as `goals`.",
  conditions: () => "What has to be true, as an object. What stands in it depends on `kind`, and [the guide has a table](../alerts.md#from-a-program).",
};
const NARROW = "Only visits that match, such as `filter.channel=Email` or `filter.country=SE`. [All names, and how to leave something out](../api.md#filters).";
function settingOf(name: string, schema: Schema, names: string[], ours = ""): [string, string] {
  if (name === "filters") return ["filter.<name>", NARROW];
  // Without a period to choose, the first and the last day stand on their own, and the report says so itself.
  if (COMMON[name] && (!schema.enum || schema.enum.length > 2) && (!["from", "to", "timezone"].includes(name) || names.includes("range"))) return [name, COMMON[name](schema)];
  const { enum: given, minimum, maximum, minItems, maxItems, items, type, description = ours } = schema, all = given?.filter(Boolean), said = description === ours ? ours : marked(description, names);
  if (type === "array" && items?.enum) return [name, `${codes(items.enum)}. ${said} Several go with a comma in between.`];
  if (type === "array" && items?.properties) return [name, `${said.replace(/ Example: .*$/, "")} Written as JSON, with ${minItems} to ${maxItems} steps. Each step has ${codes(["event", "page"]).replace(", ", " or ")}, and may have ${codes(Object.keys(items.properties).filter(key => key !== "event" && key !== "page")).replace(/, (?=[^,]*$)/, " and ")}. [What they mean](../funnels.md#from-outside).`];
  // Some descriptions name their values themselves.
  const values = all && !all.every(value => new RegExp(`\\b${value}\\b`).test(description)) ? `${codes(all)}.` : type === "boolean" ? "`true` or `false`." : type === "array" ? "A list." : type === "integer" ? `A whole number${maximum ? `, ${minimum ?? 0} to ${maximum}` : ""}.` : "";
  return [name, [values, said].filter(Boolean).join(" ")];
}
function settings({ name: of, input }: Pick<Report, "name" | "input">, answer: Fields, word = "Setting"): string {
  const needed = new Set(input.required ?? []), names = [...namesIn(answer), ...Object.keys(input.properties)], rows = Object.entries(input.properties as Record<string, Schema>).map(([name, schema]) => [settingOf(name, schema, names, SAID[of]?.settings?.[name]), needed.has(name)] as const).toSorted((a, b) => Number(b[1]) - Number(a[1]));
  if (!rows.length) return "This report has no settings.";
  return [`| ${word} | What it does |`, "| --- | --- |", ...rows.map(([[name, said], must]) => `| \`${name}\` | ${must ? "Needed. " : ""}${said.replaceAll("|", "\\|")} |`)].join("\n");
}

const block = (language: string, lines: string) => `\`\`\`${language}\n${lines}\n\`\`\``;

/** What a key has to be allowed for a report. */
const wantsOf = (name: string): string => !wants(name).length ? "**Key.** Any key." : `**Key.** One that may do this: ${wants(name).map(right => RIGHTS[right].label.toLowerCase()).join(" and ")}. [Where to make one](../api.md#get-a-key).`;

function pageOf(report: Pick<Report, "name" | "title" | "description" | "input">): ReferenceSheet {
  const { name, title } = report, { about, part, more, answer, list, bare } = SAID[name], { ask, answer: example } = EXAMPLES[name], { curl, js } = askedWith(name, ask);
  const text = `# ${title}: ${code(name)}

${marked(report.description, [...namesIn(answer), ...Object.keys(report.input.properties), ...valuesIn(report.input)])}

${more}

## Ask

${block("bash", curl)}

${block("js", js)}
${name === "run_funnel" ? `\nSteps of your own go along as a list, written as JSON:\n\n${block("bash", askedWith(name, { steps: '[{"page":"/pricing"},{"event":"signup_completed"}]', counts: "mixed" }).curl)}\n` : ""}
${wantsOf(name)}

[The API](../api.md) says where the key comes from, what an error means and how often you may ask.

## Settings

${settings(report, answer)}

## Answer

This is what a made-up site answers. Long lists are cut short here.

${block("json", tidy(example))}

## Fields

${list ? "The answer is a list. Each entry has these fields.\n\n" : ""}${told(answer).join("\n")}
${bare ? `\n## Without a setting\n\n${bare.says}\n\n${told(bare.answer).join("\n")}\n` : ""}`;
  return { path: `api/${name}`, name: title, about, part, description: `${about} Its settings, every field and an example.`, source: "lib/docs/answers.ts", text };
}

/** The same request on a command line and in JavaScript. */
const sending = (address: string, send: unknown) => `${block("bash", `curl ${address} \\\n  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${tidy(send, undefined, 2, 6)}'`)}

${block("js", `const url = "${address}";\nconst response = await fetch(url, {\n  method: "POST",\n  headers: {\n    Authorization: \`Bearer \${process.env.FRONDSIGHT_WRITE_KEY}\`,\n    "Content-Type": "application/json",\n  },\n  body: JSON.stringify(${tidy(send, undefined, 2, 23).replace(/"([A-Za-z_]\w*)":/g, "$1:")}),\n});\nconst answer = await response.json();`)}`;

/** The page of a change that a program can make. */
function pageFor(change: Pick<Change, "name" | "title" | "description" | "input" | "right">): ReferenceSheet {
  const { name, title, description, input, right } = change, { about, more, send, answer, given: example } = CHANGED[name];
  const text = `# ${title}: ${code(name)}

${marked(description, [...namesIn(answer), ...Object.keys(input.properties)])}

${more}

## Send

${sending(`${ADDRESS}/api/v1/changes/${name}`, send)}

**Key.** One that may do this: ${RIGHTS[right].label.toLowerCase()}. [Where to make one](../api.md#get-a-key).

**Limits.** One change and 64 kB in one request. [How often you may ask](../api.md#how-often-you-may-ask) is the same for reports and changes.

## What to send

${settings(change, answer, "Field")}
| \`dry\` | \`true\` checks everything, says what would happen, and changes nothing. |

## Answer

${block("json", tidy(example))}

${told(answer).join("\n")}

[What an error means](../api.md#when-something-goes-wrong) is the same for every address.
`;
  return { path: `api/${name}`, name: title, about, part: CHANGE, description: `${about} What to send, what the answer says, and an example.`, source: "lib/docs/changing.ts", text };
}

function pageTo(name: string): ReferenceSheet {
  const { title, about, says, more, key, much, body, several, query, send, answer, given: example, errors } = TAKES[name], address = `${ADDRESS}/api/v1/${name}`;
  const text = `# ${title}: ${code(`/${name}`)}

${says}

${more}

## Send

${sending(address, send)}

**Key.** ${key} [Where to make one](../api.md#get-a-key).

**Limits.** ${much}

## What to send

${several ? `One of these, a list of them, or \`{"${several}": [...]}\`.\n\n` : ""}${told(body).join("\n")}
${query ? `\nIn the address, behind a question mark:\n\n${told(query).join("\n")}\n` : ""}
## Answer

${block("json", tidy(example))}

${told(answer).join("\n")}

[What an error means](../api.md#when-something-goes-wrong) is the same for every address.${(errors ?? []).map(([status, means]) => ` This one also knows ${status}: ${means.charAt(0).toLowerCase()}${means.slice(1)}`).join("")}
`;
  return { path: `api/${name}`, name: title, about, part: SEND, description: `${about} What to send, what the answer says, and an example.`, source: "lib/docs/sending.ts", text };
}

/** All pages in the order of the list. */
export function referenceSheets(): ReferenceSheet[] {
  const known = everyReport().filter(({ name }) => name in SAID && name in EXAMPLES);
  return [...PARTS.flatMap(part => known.filter(({ name }) => SAID[name].part === part).map(pageOf)), ...Object.keys(TAKES).map(pageTo), ...everyChange().filter(({ name }) => name in CHANGED).map(pageFor)];
}
/** The same as a list, for a page that stands alone. */
export const REFERENCE_LINES = () => { const sheets = referenceSheets(); return [...PARTS, SEND, CHANGE].map(part => `### ${part}\n\n${sheets.filter(one => one.part === part).map(one => `- [${one.name}](${one.path}.md): ${one.about}`).join("\n")}`).join("\n\n"); };
