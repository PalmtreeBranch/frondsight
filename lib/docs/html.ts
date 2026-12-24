/** A page as HTML text, for whoever reads it somewhere else, such as in a feed reader. The pages here are made by components. */
import type { Block, Words } from "./markdown.ts";

export const escape = (text: string) => text.replace(/[&<>"]/g, sign => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[sign]};`);
type Lead = (to: string) => string;
const say = (words: Words, lead: Lead): string => words.map(word => (typeof word === "string" ? escape(word) : "code" in word ? `<code>${escape(word.code)}</code>` : "strong" in word ? `<strong>${say(word.strong, lead)}</strong>` : "em" in word ? `<em>${say(word.em, lead)}</em>` : "picture" in word ? `<img src="${escape(lead(word.picture))}" alt="${escape(word.alt)}">` : `<a href="${escape(lead(word.to))}">${say(word.words, lead)}</a>`)).join("");
/** `lead` makes a whole address of a link, because a reader elsewhere does not know where the page stood. */
export const html = (blocks: Block[], lead: Lead): string => blocks.map(block => {
  if (block.kind === "heading") return `<h${block.level}>${say(block.words, lead)}</h${block.level}>`;
  if (block.kind === "text") return `<p>${say(block.words, lead)}</p>`;
  if (block.kind === "code") return `<pre><code>${escape(block.code)}</code></pre>`;
  if (block.kind === "list") { const list = block.first === undefined ? "ul" : "ol"; return `<${list}>${block.items.map(item => `<li>${item.length === 1 && item[0].kind === "text" ? say(item[0].words, lead) : html(item, lead)}</li>`).join("")}</${list}>`; }
  if (block.kind === "quote") return `<blockquote>${html(block.blocks, lead)}</blockquote>`;
  const row = (cells: Words[], cell: "th" | "td") => `<tr>${cells.map(words => `<${cell}>${say(words, lead)}</${cell}>`).join("")}</tr>`;
  return `<table>${row(block.head, "th")}${block.rows.map(cells => row(cells, "td")).join("")}</table>`;
}).join("\n");
