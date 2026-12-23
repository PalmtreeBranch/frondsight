/**
 * A clock that a test turns itself, so half a year goes by in a moment. It is the one of this process and the one of the
 * database, or the two would disagree about what is over. Between two turns it goes on like every other.
 *
 * Nobody can turn the clock of a Postgres. But `now()` is a function there, and the path of a connection says which one is
 * meant. So the connections of this process come upon one of ours first, and the defaults of the tables lead to it as well.
 * To every other connection it says what the real one says, also after a run that was cut off.
 */
import type pg from "pg";
import { vi } from "vitest";
import { pool } from "../lib/core/db.ts";
import { sql } from "./helpers.ts";

const Real = Date, PATH = "turned,pg_catalog,public", holder = globalThis as unknown as { __frondsightPool?: pg.Pool };
let ahead = 0;
class Turned extends Real {
  constructor(...given: unknown[]) { if (given.length) super(...(given as [number])); else super(Real.now() + ahead); }
  static override now() { return Real.now() + ahead; }
  static override [Symbol.hasInstance](value: unknown) { return value instanceof Real; }
}

/** To a moment, or on by so many days. */
export async function turn(to: Date | number) {
  ahead = typeof to === "number" ? ahead + to * 86_400_000 : to.getTime() - Real.now();
  await sql("update turned.clock set ahead = $1 * interval '1 millisecond'", [ahead]);
}

/** Connections are made anew, because each keeps the path that it began with. */
async function connected(path: string) { await holder.__frondsightPool?.end(); holder.__frondsightPool = undefined; pool().options.options += path; }
const defaults = (now: string) => sql(`do $$ declare c record; begin
  perform set_config('search_path', 'pg_catalog', true);
  for c in select table_name, column_name, column_default as text from information_schema.columns where table_schema = 'frondsight' and column_default like '%now()%'
  loop execute format('alter table frondsight.%I alter column %I set default %s', c.table_name, c.column_name, replace(replace(c.text, 'turned.now()', 'now()'), 'now()', '${now}')); end loop; end $$`);

/** Before anything else. Gives back what makes the clock go right again. */
export async function takeClock(start: Date): Promise<() => Promise<void>> {
  await sql(`create schema if not exists turned; create table if not exists turned.clock (ahead interval); truncate turned.clock; insert into turned.clock values ('0');
    create or replace function turned.now() returns timestamptz language sql stable as $$ select pg_catalog.now() + case when current_setting('search_path') = '${PATH}' then (select ahead from turned.clock) else '0' end $$`);
  await defaults("turned.now()"); await connected(` -c search_path=${PATH}`); vi.stubGlobal("Date", Turned); await turn(start);
  return async () => { vi.stubGlobal("Date", Real); await connected(""); await defaults("now()"); await sql("drop schema turned cascade"); };
}
