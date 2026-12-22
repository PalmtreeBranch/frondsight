/**
 * Every migration runs once, in order, inside a transaction. Add new ones to the end and never edit a released one.
 * Everything lives in its own schema, so FrondSight can share a database with another app.
 */
export const migrations: { id: string; sql: string }[] = [
  {
    id: "001_init",
    sql: /* sql */ `
create table frondsight.members (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  role text not null default 'viewer' check (role in ('admin', 'viewer')),
  session_epoch integer not null default 1,
  created_at timestamptz not null default now()
);

create table frondsight.sites (
  id text primary key,
  name text not null,
  hostnames text[] not null default '{}',
  timezone text not null default 'UTC',
  currency text not null default 'EUR',
  privacy_guard boolean not null default true,
  signup_event text not null default 'signup_completed',
  account_noun text not null default 'account',
  account_label_prop text,
  account_link_template text,
  slack_webhook_enc text,
  stripe_secret_enc text,
  alert_emails text[] not null default '{}',
  weekly_summary boolean not null default false,
  last_weekly_on date,
  created_at timestamptz not null default now()
);

create table frondsight.daily_salts (day date primary key, salt text not null);

create table frondsight.accounts (
  site_id text not null references frondsight.sites(id) on delete cascade,
  id text not null,
  props jsonb not null default '{}',
  created_at timestamptz,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  excluded boolean not null default false,
  excluded_by text,
  channel text,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  landing_path text,
  attributed_by text,
  primary key (site_id, id)
);
create index accounts_created on frondsight.accounts (site_id, created_at);
create index accounts_seen on frondsight.accounts (site_id, last_seen_at desc nulls last);

create table frondsight.users (
  site_id text not null references frondsight.sites(id) on delete cascade,
  id text not null,
  account_id text,
  props jsonb not null default '{}',
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  primary key (site_id, id)
);
create index users_account on frondsight.users (site_id, account_id);

create table frondsight.sessions (
  id uuid primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  visitor_id text not null,
  user_id text,
  account_id text,
  started_at timestamptz not null,
  last_at timestamptz not null,
  pageviews integer not null default 0,
  custom_events integer not null default 0,
  entry_path text,
  exit_path text,
  channel text not null default 'Direct',
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  country text,
  device text,
  browser text,
  os text
);
create index sessions_time on frondsight.sessions (site_id, started_at);
create index sessions_visitor on frondsight.sessions (site_id, visitor_id, last_at desc);
create index sessions_account on frondsight.sessions (site_id, account_id, started_at) where account_id is not null;

create table frondsight.events (
  id bigint generated always as identity primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  ts timestamptz not null,
  received_at timestamptz not null default now(),
  name text not null,
  source text not null check (source in ('browser', 'server', 'sync', 'stripe')),
  visitor_id text,
  session_id uuid,
  user_id text,
  account_id text,
  path text,
  hostname text,
  channel text,
  country text,
  device text,
  props jsonb not null default '{}',
  revenue numeric(16, 3),
  currency text,
  dedupe_key text
);
create unique index events_dedupe on frondsight.events (site_id, dedupe_key) where dedupe_key is not null;
create index events_time on frondsight.events (site_id, ts);
create index events_name on frondsight.events (site_id, name, ts);
create index events_account on frondsight.events (site_id, account_id, ts) where account_id is not null;
create index events_user on frondsight.events (site_id, user_id, ts) where user_id is not null;
create index events_visitor on frondsight.events (site_id, visitor_id, ts) where visitor_id is not null;
create index events_session on frondsight.events (session_id) where session_id is not null;
create index events_revenue on frondsight.events (site_id, ts) where revenue is not null;

create table frondsight.funnels (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null,
  entity text not null default 'account' check (entity in ('account', 'user', 'visitor', 'mixed')),
  ordering text not null default 'sequential' check (ordering in ('sequential', 'any')),
  window_hours integer not null default 720 check (window_hours between 1 and 8760),
  steps jsonb not null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

create table frondsight.alert_rules (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('stuck', 'quiet')),
  config jsonb not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table frondsight.alert_firings (
  id bigint generated always as identity primary key,
  rule_id uuid not null references frondsight.alert_rules(id) on delete cascade,
  site_id text not null references frondsight.sites(id) on delete cascade,
  account_id text not null,
  dedupe text not null,
  since timestamptz not null,
  fired_at timestamptz not null default now(),
  delivered_at timestamptz,
  attempts integer not null default 0,
  last_error text,
  unique (rule_id, account_id, dedupe)
);
create index firings_site on frondsight.alert_firings (site_id, fired_at desc);

create table frondsight.sources (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null,
  url_env text not null,
  mapping jsonb not null,
  enabled boolean not null default true,
  last_started_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  warnings jsonb not null default '[]',
  created_at timestamptz not null default now()
);

create table frondsight.source_cursors (
  source_id uuid not null references frondsight.sources(id) on delete cascade,
  stream text not null,
  cursor_ts text,
  cursor_id text,
  rows_synced bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (source_id, stream)
);

create table frondsight.api_keys (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('write', 'read')),
  prefix text not null,
  hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table frondsight.stripe_customers (
  site_id text not null references frondsight.sites(id) on delete cascade,
  customer_id text not null,
  account_id text not null,
  primary key (site_id, customer_id)
);
`,
  },
];
