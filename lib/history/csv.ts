/** Tables as text, read row by row while the file comes in, so that a large one never stands in memory. */
const QUOTE = 34, LF = 10, CR = 13;
/** The longest row that is read. One quotation mark too many would otherwise pull a whole file into memory. */
const LONGEST = 100_000;
const unreadable = (row: number) => new Error(`Row ${row.toLocaleString("en")} cannot be read. Take the file as it came, not one that was opened and saved again.`);

/**
 * Puts every whole row of a text into `rows` and gives back where the first one begins that is not finished. `last` says that
 * nothing comes after this text. `before` is how many rows there were already, for the number in an error.
 */
function take(text: string, separator: number, last: boolean, rows: string[][], before: number): number {
  let at = 0;
  const end = text.length;
  while (at < end) {
    const row: string[] = [];
    for (let p = at; ; p++) {
      let value: string;
      if (text.charCodeAt(p) === QUOTE) {
        let to = text.indexOf('"', p + 1), twice = false;
        while (to >= 0 && text.charCodeAt(to + 1) === QUOTE) { twice = true; to = text.indexOf('"', to + 2); }
        if (to < 0 && last) throw unreadable(before + rows.length + 1);
        // The next piece can begin with the second of two quotation marks.
        if (to < 0 || (to + 1 === end && !last)) return at;
        value = twice ? text.slice(p + 1, to).replaceAll('""', '"') : text.slice(p + 1, to);
        p = to + 1;
      } else {
        const from = p;
        for (let sign = text.charCodeAt(p); p < end && sign !== separator && sign !== LF && sign !== CR; sign = text.charCodeAt(++p)) if (sign === QUOTE) throw unreadable(before + rows.length + 1);
        if (p === end && !last) return at;
        value = text.slice(from, p);
        // ClickHouse writes this for nothing.
        if (value === "\\N") value = "";
      }
      row.push(value);
      const sign = text.charCodeAt(p);
      if (p < end && sign === separator) continue;
      if (p < end && sign !== CR && sign !== LF) throw unreadable(before + rows.length + 1);
      if (sign === CR && p + 1 === end && !last) return at;
      at = p + (sign === CR && text.charCodeAt(p + 1) === LF ? 2 : 1);
      break;
    }
    if (row.length > 1 || row[0]) rows.push(row);
  }
  return end;
}

/** Spreadsheets in some countries put a semicolon where others put a comma. The names of the columns have neither. */
const separatorOf = (line: string) => [",", ";", "\t"].map(sign => [sign, line.split(sign).length] as const).sort((a, b) => b[1] - a[1])[0][0].charCodeAt(0);

/** The rows of a table, the line of names first, and how many bytes were read by then. */
export async function* rowsOf(bytes: AsyncIterable<Uint8Array>): AsyncGenerator<{ rows: string[][]; read: number }> {
  let decoder: TextDecoder | undefined, text = "", separator: number | undefined, read = 0, before = 0;
  const cut = (last: boolean): string[][] => {
    separator ??= /[\r\n]/.test(text) || last ? separatorOf(/^[^\r\n]*/.exec(text)![0]) : undefined;
    const rows: string[][] = [];
    if (separator !== undefined) text = text.slice(take(text, separator, last, rows, before));
    if (text.length > LONGEST) throw unreadable(before + rows.length + 1);
    before += rows.length;
    return rows;
  };
  for await (const chunk of bytes) {
    // Excel's "Unicode text" has two bytes for every letter, and a mark in front that says so.
    decoder ??= new TextDecoder(chunk[0] === 0xff && chunk[1] === 0xfe ? "utf-16le" : "utf-8");
    text += decoder.decode(chunk, { stream: true });
    read += chunk.length;
    const rows = cut(false);
    if (rows.length) yield { rows, read };
  }
  text += decoder?.decode() ?? "";
  const rows = cut(true);
  if (rows.length) yield { rows, read };
}

/** All rows of a text that is there already, such as a piece that a page sent. */
export function rowsIn(text: string): string[][] {
  const rows: string[][] = [];
  take(text, 44, true, rows, 0);
  return rows;
}

const cell = (value: unknown): string => { const text = value === null || value === undefined ? "" : String(value); return /[",\r\n]/.test(text) || text === "\\N" ? `"${text.replaceAll('"', '""')}"` : text; };
export const rowText = (cells: readonly unknown[]): string => `${cells.map(cell).join(",")}\n`;
