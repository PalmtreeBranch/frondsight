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
  {
    id: "002_attribution",
    sql: /* sql */ `
-- What was erased must stay gone, also when your database or Stripe sends it again. Only a hash of the id is kept.
create table frondsight.erased (
  site_id text not null references frondsight.sites(id) on delete cascade,
  kind text not null check (kind in ('account', 'user', 'customer')),
  hash text not null,
  erased_at timestamptz not null default now(),
  primary key (site_id, hash)
);

-- One process at a time does the background work.
create table frondsight.leases (name text primary key, holder text not null, until timestamptz not null);

-- The channel worked out from the visit, before your own rules, so a rule can be changed and undone for old visits too.
alter table frondsight.sessions add column auto_channel text, add column click_id text;
update frondsight.sessions set auto_channel = channel;
alter table frondsight.accounts add column auto_channel text, add column utm_content text, add column utm_term text,
  -- Properties set by your server or database. A browser cannot change them.
  add column trusted_keys text[] not null default '{}';
update frondsight.accounts set auto_channel = channel;

alter table frondsight.sites add column retention_months integer check (retention_months between 1 and 120), add column setup_hidden boolean not null default false;

create table frondsight.channel_rules (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  field text not null check (field in ('utm_source', 'utm_medium', 'utm_campaign', 'referrer_host', 'landing_path')),
  op text not null check (op in ('is', 'contains', 'starts')),
  value text not null,
  channel text not null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index channel_rules_site on frondsight.channel_rules (site_id, position);

create table frondsight.links (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null,
  url text not null,
  utm_source text not null,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  created_at timestamptz not null default now()
);
create index links_site on frondsight.links (site_id, created_at desc);

-- What was paid for ads, in the site's currency. A row can cover one day or a longer stretch.
create table frondsight.spend (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  first_day date not null,
  last_day date not null,
  channel text not null,
  utm_source text,
  utm_campaign text,
  amount numeric(14, 2) not null check (amount >= 0),
  external_id text,
  created_at timestamptz not null default now(),
  check (last_day >= first_day)
);
create index spend_days on frondsight.spend (site_id, first_day, last_day);
create unique index spend_external on frondsight.spend (site_id, external_id) where external_id is not null;

create index sessions_source on frondsight.sessions (site_id, utm_source, started_at) where utm_source is not null;
create index sessions_user on frondsight.sessions (site_id, user_id, started_at) where user_id is not null;
create index events_stripe_customer on frondsight.events (site_id, (props ->> 'customer')) where source = 'stripe';
create index events_stripe_payment on frondsight.events (site_id, (props ->> 'payment')) where source = 'stripe';

-- Sign-in for assistants such as Claude. Codes and tokens are stored as hashes.
create table frondsight.oauth_clients (
  id text primary key,
  name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);
create table frondsight.oauth_grants (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references frondsight.oauth_clients(id) on delete cascade,
  member_id uuid not null references frondsight.members(id) on delete cascade,
  site_id text not null references frondsight.sites(id) on delete cascade,
  code_hash text unique,
  code_expires_at timestamptz,
  code_challenge text,
  redirect_uri text,
  access_hash text unique,
  access_expires_at timestamptz,
  refresh_hash text unique,
  refresh_expires_at timestamptz,
  old_refresh_hash text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index oauth_grants_site on frondsight.oauth_grants (site_id, created_at desc);

-- Adds properties to the ones already there, leaves locked ones alone, and stops at a hundred.
create function frondsight.merge_props(old jsonb, new jsonb, locked text[]) returns jsonb language sql immutable set search_path = pg_catalog as $$
  select case
    when old @> (new - locked) then old
    when (select count(*) from jsonb_object_keys(old || (new - locked))) <= 100 then old || (new - locked)
    else old || coalesce((select jsonb_object_agg(key, value) from jsonb_each(new - locked) where old ? key), '{}')
  end
$$;
`,
  },
  {
    id: "003_signals",
    sql: /* sql */ `
-- What reached the server without being counted, such as a visit from a domain that is not on the list. The setup pages show it.
create table frondsight.signals (
  site_id text not null references frondsight.sites(id) on delete cascade,
  kind text not null,
  detail text not null default '',
  last_at timestamptz not null default now(),
  primary key (site_id, kind, detail)
);
alter table frondsight.alert_firings add column tried_at timestamptz;
`,
  },
  {
    id: "004_made_by",
    sql: /* sql */ `
-- The one database that ever spoke of this account, so what a database brought can be taken back.
alter table frondsight.accounts add column made_by uuid;
-- Goes up when the mapping changes, so a read that began before it stops.
alter table frondsight.sources add column version integer not null default 1;
`,
  },
  {
    id: "005_app_sign_in",
    sql: /* sql */ `
-- No site means every site. Each renewal of the tokens is a turn, and "used" says whether the pair of this turn has been seen.
alter table frondsight.oauth_grants alter column site_id drop not null;
alter table frondsight.oauth_grants add column turn integer not null default 0;
alter table frondsight.oauth_grants add column turned_at timestamptz;
alter table frondsight.oauth_grants add column used boolean not null default false;
alter table frondsight.oauth_clients add column used_at timestamptz;
create index oauth_grants_old on frondsight.oauth_grants (old_refresh_hash);
create index oauth_grants_client on frondsight.oauth_grants (client_id, member_id);
create index oauth_grants_member on frondsight.oauth_grants (member_id);
`,
  },
  {
    id: "006_tidy_tags",
    sql: /* sql */ `
-- Campaign tags are written in one way from here on: lower case, with a dash for a space. "Spring Sale" from an ad account
-- and "spring-sale" from a link used to be two campaigns, one with the cost and one with the customers.
create function frondsight.tidy_tag(tag text) returns text language sql immutable set search_path = pg_catalog as $$ select nullif(lower(regexp_replace(btrim(tag, E' \\t\\n\\r'), '\\s+', '-', 'g')), '') $$;
update frondsight.sessions set utm_source = frondsight.tidy_tag(utm_source), utm_medium = frondsight.tidy_tag(utm_medium), utm_campaign = frondsight.tidy_tag(utm_campaign), utm_content = frondsight.tidy_tag(utm_content), utm_term = frondsight.tidy_tag(utm_term)
  where (utm_source, utm_medium, utm_campaign, utm_content, utm_term) is distinct from (frondsight.tidy_tag(utm_source), frondsight.tidy_tag(utm_medium), frondsight.tidy_tag(utm_campaign), frondsight.tidy_tag(utm_content), frondsight.tidy_tag(utm_term));
update frondsight.accounts set utm_source = frondsight.tidy_tag(utm_source), utm_medium = frondsight.tidy_tag(utm_medium), utm_campaign = frondsight.tidy_tag(utm_campaign), utm_content = frondsight.tidy_tag(utm_content), utm_term = frondsight.tidy_tag(utm_term)
  where (utm_source, utm_medium, utm_campaign, utm_content, utm_term) is distinct from (frondsight.tidy_tag(utm_source), frondsight.tidy_tag(utm_medium), frondsight.tidy_tag(utm_campaign), frondsight.tidy_tag(utm_content), frondsight.tidy_tag(utm_term));
-- An imported row is known by a hash of its days, channel, source and campaign, so the same file never counts twice. Rows
-- whose names have become the same are added up under the new hash.
with old as (
  delete from frondsight.spend where external_id ~ '^[0-9a-f]{32}$' and (utm_source, utm_campaign) is distinct from (frondsight.tidy_tag(utm_source), frondsight.tidy_tag(utm_campaign)) returning *
), tidy as (
  select site_id, first_day, last_day, channel, frondsight.tidy_tag(utm_source) as utm_source, frondsight.tidy_tag(utm_campaign) as utm_campaign, sum(amount) as amount from old group by 1, 2, 3, 4, 5, 6
)
insert into frondsight.spend as s (site_id, first_day, last_day, channel, utm_source, utm_campaign, amount, external_id)
  select t.*, left(encode(sha256(convert_to('[' || concat_ws(',', to_json(first_day::text), to_json(last_day::text), to_json(channel), coalesce(to_json(utm_source)::text, 'null'), coalesce(to_json(utm_campaign)::text, 'null')) || ']', 'UTF8')), 'hex'), 32) from tidy t
  on conflict (site_id, external_id) where external_id is not null do update set amount = s.amount + excluded.amount;
update frondsight.spend set utm_source = frondsight.tidy_tag(utm_source), utm_campaign = frondsight.tidy_tag(utm_campaign) where (utm_source, utm_campaign) is distinct from (frondsight.tidy_tag(utm_source), frondsight.tidy_tag(utm_campaign));
drop function frondsight.tidy_tag(text);
`,
  },
  {
    id: "007_campaign_names",
    sql: /* sql */ `
-- An ad platform knows a campaign by a number and puts that number on its links. "title" is what the campaign is called in the ad
-- account, once an export has said it. "name" is what it is called here.
create table frondsight.campaigns (
  site_id text not null references frondsight.sites(id) on delete cascade,
  id text not null,
  title text,
  name text not null,
  by_hand boolean not null default false,
  primary key (site_id, id)
);
-- "auto_campaign" means that the link had only the number, so utm_campaign follows the name of the campaign.
alter table frondsight.sessions add column campaign_id text, add column auto_campaign boolean not null default false;
alter table frondsight.accounts add column campaign_id text;
update frondsight.sessions set campaign_id = split_part(utm_campaign, '_', 1), utm_campaign = split_part(utm_campaign, '_', 1), auto_campaign = true
  where utm_campaign ~ '^(?!20[0-9]{2}[01][0-9][0-3][0-9]$)[0-9]{7,20}(_[0-9]{7,20}){0,2}$';
update frondsight.accounts set campaign_id = split_part(utm_campaign, '_', 1), utm_campaign = split_part(utm_campaign, '_', 1)
  where utm_campaign ~ '^(?!20[0-9]{2}[01][0-9][0-3][0-9]$)[0-9]{7,20}(_[0-9]{7,20}){0,2}$';
create index sessions_campaign on frondsight.sessions (site_id, campaign_id) where campaign_id is not null;
-- A cost was known by a hash with its channel in it. A new channel rule changed the channel, and the same file counted twice.
-- It is known by its days, source and campaign now, and keeps the channel it came with, so a rule can be taken back.
alter table frondsight.spend add column auto_channel text, add column campaign_id text, add column title text;
update frondsight.spend set auto_channel = channel, title = utm_campaign, external_id = case when external_id like 'api:%' then external_id end;
alter table frondsight.spend alter column auto_channel set not null;
`,
  },
  {
    id: "008_recurring",
    sql: /* sql */ `
-- One key per site that can only read. Stripe is asked what is new, so nothing has to be set up over there.
create table frondsight.stripe_connections (
  site_id text primary key references frondsight.sites(id) on delete cascade,
  key_enc text not null,
  key_end text not null,
  -- Everything a sandbox holds is a test, so such a key belongs to a site that is made for trying things out.
  test boolean not null default false,
  connected_at timestamptz not null default date_trunc('milliseconds', now()),
  -- When Stripe was last asked, and when that last worked.
  asked_at timestamptz,
  ok_at timestamptz,
  error text,
  -- What the key may not read, although the rest works.
  without text[] not null default '{}',
  -- Where the reading of the past stands: which list, and the last thing read in it. Empty once all of it is here.
  stage text,
  after_id text,
  since timestamptz,
  counts jsonb not null default '{}',
  -- Everything that happened before this moment is here, and these are the last events that were read.
  heard_at timestamptz not null,
  heard text[] not null default '{}'
);

-- What a customer pays again and again, whoever says so: Stripe, your database or your server.
create table frondsight.subscriptions (
  site_id text not null references frondsight.sites(id) on delete cascade,
  id text not null,
  source text not null check (source in ('server', 'sync', 'stripe')),
  account_id text,
  customer_id text,
  plan text,
  status text not null check (status in ('trial', 'active', 'late', 'paused', 'ended')),
  currency text not null,
  -- What it is worth a month while it runs.
  monthly numeric(16, 4) not null,
  started_at timestamptz not null,
  trial_ends_at timestamptz,
  -- When the customer said no, when it will end, and when it did.
  canceled_at timestamptz,
  ends_at timestamptz,
  ended_at timestamptz,
  props jsonb not null default '{}',
  -- Discounts that last as long as the subscription does.
  lasting text[] not null default '{}',
  primary key (site_id, id)
);
create index subscriptions_account on frondsight.subscriptions (site_id, account_id) where account_id is not null;
create index subscriptions_customer on frondsight.subscriptions (site_id, customer_id) where customer_id is not null;

-- From when on a subscription was worth how much a month. The last row before a day says what it was worth that day.
create table frondsight.subscription_changes (
  site_id text not null,
  subscription_id text not null,
  at timestamptz not null,
  -- Empty while a bill has only told that something changed, and not yet to what.
  monthly numeric(16, 4),
  plan text,
  how text not null check (how in ('start', 'bill', 'seen', 'planned')),
  primary key (site_id, subscription_id, at),
  foreign key (site_id, subscription_id) references frondsight.subscriptions (site_id, id) on delete cascade
);
create index subscription_changes_planned on frondsight.subscription_changes (site_id, at) where how = 'planned';

-- A subscription that ended within so many days was a mistake or a test, and never a customer who left.
alter table frondsight.sites add column short_days integer not null default 0 check (short_days between 0 and 90);
`,
  },
  {
    id: "009_leads",
    sql: /* sql */ `
-- Somebody who raised a hand: sent a form, booked a demo, tapped a phone number. A row of its own, because it changes
-- afterwards: it gets a status, and some day perhaps an account.
create table frondsight.leads (
  site_id text not null references frondsight.sites(id) on delete cascade,
  id text not null,
  source text not null check (source in ('browser', 'server', 'sync')),
  at timestamptz not null,
  kind text not null,
  -- Without case, spaces and signs, so "Demo request" on the page and "demo_request" from the server are one kind.
  kind_key text not null,
  visitor_id text,
  session_id uuid,
  user_id text,
  account_id text,
  path text,
  status text,
  props jsonb not null default '{}',
  -- Where it came from, when no visit can say it: a phone call never had one, and old visits are deleted.
  channel text,
  auto_channel text,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  landing_path text,
  campaign_id text,
  primary key (site_id, id)
);
create index leads_time on frondsight.leads (site_id, at);
create index leads_account on frondsight.leads (site_id, account_id, at) where account_id is not null;
create index leads_visitor on frondsight.leads (site_id, visitor_id) where visitor_id is not null;
create index leads_session on frondsight.leads (session_id) where session_id is not null;
-- A lead that was erased must not come back with the next reading of your database.
alter table frondsight.erased drop constraint erased_kind_check;
alter table frondsight.erased add constraint erased_kind_check check (kind in ('account', 'user', 'customer', 'lead'));
`,
  },
  {
    id: "010_own_tables",
    sql: /* sql */ `
-- Which line of your database told of a subscription, so that it can leave with that line, and what its row said the last
-- time, so that one that says the same again costs nothing.
alter table frondsight.subscriptions add column line text, add column told text;
create index subscriptions_line on frondsight.subscriptions (site_id, line) where line is not null;
alter table frondsight.leads add column told text;
-- When somebody last looked for rows that are gone.
alter table frondsight.source_cursors add column checked_at timestamptz;
-- A database can say who pays for whom, just as Stripe can. This is the one that did, when Stripe did not.
alter table frondsight.stripe_customers add column made_by uuid;
-- A database that was disconnected and left what it brought. Connected again, it carries on as the same one, so that
-- nothing stands there twice.
create table frondsight.former_sources (
  id uuid primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  url_env text not null,
  mapping jsonb not null,
  left_at timestamptz not null default now()
);
create index former_sources_site on frondsight.former_sources (site_id, url_env);
`,
  },
  {
    id: "011_workspaces",
    sql: /* sql */ `
create table frondsight.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  -- Empty for one that is nobody's customer: the only one of an install you run yourself, one from before HOSTED was switched on, and every one that is made while no billing is set up.
  trial_ends_at timestamptz,
  -- A plan from the operator. Without a date it has no end.
  gift_plan text, gift_until timestamptz,
  -- Until then collecting stops at ten times the plan instead of three.
  lifted_until timestamptz,
  suspended_at timestamptz, suspended_for text,
  -- When the background work first found the trial or plan over. It is emptied when a plan runs again, so every end gets its full time.
  ended_at timestamptz,
  -- From closed_at on nobody can open it. After delete_after the background work deletes its data in steps.
  closed_at timestamptz, delete_after timestamptz
);
create table frondsight.workspace_members (
  workspace_id uuid not null references frondsight.workspaces(id) on delete cascade,
  member_id uuid not null references frondsight.members(id) on delete cascade,
  role text not null default 'viewer' check (role in ('admin', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, member_id)
);
create index workspace_members_member on frondsight.workspace_members (member_id);
-- An install from before has one team that sees everything. That is one workspace.
insert into frondsight.workspaces (name) select 'FrondSight' where exists (select 1 from frondsight.members) or exists (select 1 from frondsight.sites);
insert into frondsight.workspace_members (workspace_id, member_id, role, created_at) select w.id, m.id, m.role, m.created_at from frondsight.workspaces w cross join frondsight.members m;
-- members.role stays for one release, because version 0.2 reads it. Nothing here reads or writes it.
-- alone_since: when the background work first found somebody without any workspace.
alter table frondsight.members add column alone_since timestamptz;

alter table frondsight.sites add column workspace_id uuid references frondsight.workspaces(id) on delete cascade, add column closed_at timestamptz, add column delete_after timestamptz, add column unsorted_at timestamptz;
update frondsight.sites set workspace_id = (select id from frondsight.workspaces);
alter table frondsight.sites alter column workspace_id set not null, add constraint sites_in_workspace unique (id, workspace_id);
create index sites_workspace on frondsight.sites (workspace_id);

-- A connection without a site reads every site of its workspace. It ends with the site, and with the place of its member in the workspace.
alter table frondsight.oauth_grants add column workspace_id uuid;
update frondsight.oauth_grants set workspace_id = (select id from frondsight.workspaces);
alter table frondsight.oauth_grants alter column workspace_id set not null,
  add constraint oauth_grants_member_inside foreign key (workspace_id, member_id) references frondsight.workspace_members (workspace_id, member_id) on delete cascade,
  add constraint oauth_grants_site_inside foreign key (site_id, workspace_id) references frondsight.sites (id, workspace_id) on delete cascade;
create index oauth_grants_workspace on frondsight.oauth_grants (workspace_id, member_id);
alter table frondsight.api_keys add column created_by uuid references frondsight.members(id) on delete set null;

-- A customer of a hosted install gives the address itself. It is kept encrypted, and then there is no setting to name.
-- full_at: Standing.past as it was when rows were left out. wanted_at: somebody asked for a read now.
alter table frondsight.sources alter column url_env drop not null, add column address_enc text, add column full_at bigint, add column wanted_at timestamptz,
  add constraint sources_address check (num_nonnulls(url_env, address_enc) = 1);
-- What this stream had to leave out, by day. frondsight.usage.refused holds the sum of all of them.
alter table frondsight.source_cursors add column left_out jsonb not null default '{}';
-- A database that comes back is known by the name of its setting, or by a hash of its host, port and name when a customer gave the address.
alter table frondsight.former_sources alter column url_env drop not null, add column place_hash text,
  add constraint former_sources_place check (num_nonnulls(url_env, place_hash) = 1);
create index former_sources_address on frondsight.former_sources (site_id, place_hash) where place_hash is not null;
-- Standing.past as it was when payments were left out, as for a source.
alter table frondsight.stripe_connections add column full_at bigint;

create table frondsight.invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references frondsight.workspaces(id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin', 'viewer')),
  token_hash text not null unique,
  invited_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (workspace_id, email),
  -- An invitation is worth as much as whoever sent it. When they go, it goes.
  foreign key (workspace_id, invited_by) references frondsight.workspace_members (workspace_id, member_id) on delete cascade
);
create table frondsight.mail_links (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('signup', 'reset', 'email')),
  email text not null,
  member_id uuid references frondsight.members(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index mail_links_email on frondsight.mail_links (email, kind);
-- One trial for a person, remembered without the address.
create table frondsight.trials (address_hash text primary key, used_at timestamptz not null default now());

-- What was taken in and what was turned away, both by the day the event happened, in UTC. Browser and browser_bytes are the part that came from the script.
create table frondsight.usage (
  workspace_id uuid not null references frondsight.workspaces(id) on delete cascade,
  day date not null,
  events bigint not null default 0, browser bigint not null default 0, bytes bigint not null default 0, browser_bytes bigint not null default 0, refused bigint not null default 0, slowed bigint not null default 0,
  primary key (workspace_id, day)
);
create table frondsight.billing (
  workspace_id uuid primary key references frondsight.workspaces(id) on delete cascade,
  customer_id text unique, subscription_id text unique, checkout_id text,
  plan text, interval text check (interval in ('month', 'year')), events bigint,
  -- 'none' as long as nothing was bought, otherwise Stripe's own word.
  status text not null default 'none',
  period_end timestamptz, cancel_at timestamptz, past_due_since timestamptz,
  checked_at timestamptz not null default now()
);
-- Each message goes out once for what it is about.
create table frondsight.notices (
  workspace_id uuid not null references frondsight.workspaces(id) on delete cascade,
  kind text not null, period text not null, sent_at timestamptz not null default now(),
  primary key (workspace_id, kind, period)
);
-- Who agreed to which texts. No reference on purpose: it has to outlive the workspace.
create table frondsight.agreements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null, company text not null, country text not null, address text, company_number text,
  accepted_by text not null, accepted_at timestamptz not null default now(), terms text not null, dpa text not null,
  workspace_deleted_at timestamptz
);
create index agreements_workspace on frondsight.agreements (workspace_id, accepted_at desc);
-- What was deleted lately, so it can be deleted again after a backup was put back.
create table frondsight.removed (kind text not null check (kind in ('workspace', 'site', 'member')), id text not null, at timestamptz not null default now(), primary key (kind, id));
-- What a person has to look at. Goes to SUPPORT_EMAIL, all of it in one message a day.
create table frondsight.operator_notes (key text primary key, text text not null, noted_at timestamptz not null default now(), sent_at timestamptz);
-- How many people are here now is asked every few seconds.
create index sessions_live on frondsight.sessions (site_id, last_at);
`,
  },
  {
    id: "012_parity",
    sql: `
-- What the overview holds visitors against: a figure such as revenue, or an event of the site's own as event:its_name. Empty means the one closest to money.
alter table frondsight.sites add column aim text;
`,
  },
];
