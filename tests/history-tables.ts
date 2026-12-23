/** What imports need and the migrations do not have yet. Once they do, this changes nothing. */
export const TABLES = `alter table frondsight.imports add column if not exists days datemultirange, add column if not exists rows integer not null default 0, add column if not exists timezone text,
  add column if not exists secret_enc text, add column if not exists state jsonb not null default '{}', add column if not exists error text`;
