import { sql } from "./helpers.ts";

/** Columns that notes need and 012_parity does not have yet. Once it has them, this changes nothing and can go. */
export async function noteTables() {
  await sql("alter table frondsight.note_sources add column if not exists asked_at timestamptz, add column if not exists ok_at timestamptz, add column if not exists error text, add column if not exists state jsonb not null default '{}'");
  await sql("alter table frondsight.notes add column if not exists link_id uuid references frondsight.links(id) on delete set null, add column if not exists word text");
}
