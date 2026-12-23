import type { ReactNode } from "react";
import styles from "./docs.module.css";

/** How comments begin, by language. Between the marks of the others nothing is a comment. */
const COMMENTS: Record<string, string> = {
  js: "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/", html: "<!--[\\s\\S]*?-->", sql: "--[^\\n]*", bash: "(?<=^|\\s)#[^\\n]*",
};
const LIKE: Record<string, string> = { ts: "js", tsx: "js", php: "js", ini: "bash", caddy: "bash", nginx: "bash", python: "bash", ruby: "bash", js: "js", html: "html", sql: "sql", bash: "bash", json: "json" };
/** Text in quotes. In a shell it goes over several lines, and in a page an apostrophe is no quote. */
const quoted = (language: string) => (language === "html" ? `"[^"\\n]*"` : language === "bash" ? `"(?:[^"\\\\]|\\\\[\\s\\S])*"|'[^']*'` : `"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\[\\s\\S])*\``);

/** Comments stand back and text in quotes has a colour of its own. Everything else is left as it is, so nothing can be painted wrong. A very long answer stays plain, because each word in quotes is a part of the page. */
export function paint(code: string, language: string): ReactNode {
  const like = LIKE[language]; if (!like || code.length > 100_000) return code;
  const parts: ReactNode[] = [], comment = COMMENTS[like], find = new RegExp(comment ? `(${comment})|(${quoted(like)})` : `(\\b\\B)|(${quoted(like)})`, "gm"); let at = 0;
  for (const found of code.matchAll(find)) { parts.push(code.slice(at, found.index), <span key={found.index} className={found[1] ? styles.comment : styles.quote}>{found[0]}</span>); at = found.index + found[0].length; }
  return [...parts, code.slice(at)];
}
