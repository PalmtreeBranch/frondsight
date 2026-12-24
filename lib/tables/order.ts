import { withQuery } from "../href.ts";

/** A column of numbers, which a table can be put in order by. */
export interface Column<Row> {
  key: string; label: string; cell: (row: Row) => string;
  /** Null where a row has no such number. Those stand last. */ value: (row: Row) => number | null;
  /** How many people a share is about. Of a few it says little, so those rows come after the others. */ of?: (row: Row) => number;
}
const ENOUGH = 30;

/** The rows with the most first. Without a column, or with one that is not there, they stay as the report gave them: what brought the most first. */
export function inOrder<Row>(rows: Row[], columns: Column<Row>[], asked: string | undefined): { rows: Row[]; sort: string | null } {
  const column = columns.find(({ key }) => key === asked);
  if (!column) return { rows, sort: null };
  const known = rows.map(row => ({ row, value: column.value(row), few: column.of ? column.of(row) < ENOUGH : false }));
  return { rows: known.sort((a, b) => Number(a.value === null) - Number(b.value === null) || Number(a.few) - Number(b.few) || (b.value ?? 0) - (a.value ?? 0)).map(({ row }) => row), sort: column.key };
}

/**
 * Their headings. A click sorts by a column, and a click on the one that is sorted goes back to the usual order. The address has
 * to say so, or the order that somebody left the table in would come back (remember.ts).
 */
export const headings = <Row>(columns: Column<Row>[], sort: string | null, table: string, path: string, query: Record<string, string | string[] | undefined>, /** What the order is called in the address. */ name = "sort") =>
  columns.map(({ key, label }) => ({ label, num: true, href: withQuery(path, query, { [name]: key === sort ? "best" : key, p: null }), sorted: key === sort, keep: [table, key === sort ? null : key] as [string, string | null] }));
