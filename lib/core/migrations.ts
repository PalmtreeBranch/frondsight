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
    sql: /* sql */ `
-- What the overview holds visitors against: a figure such as revenue, or an event of the site's own as event:its_name. Empty means the one closest to money.
-- left_out: { paths, addresses, countries, hosts }, compared while a visit arrives. shield: what to do when made-up visits rush in.
-- bots: { off: [ids], hidden }. keep_totals: the sums of days whose visits became too old stay, but not where somebody chose a shorter time.
-- convert: count payments in other currencies as well. single_visits: visits may be looked at one by one. joined: other domains with the same visitors.
-- own_accounts: a user is not an account of their own here. score: whether accounts are rated, and null is what fits the site.
-- new_sites: tell of the first visits from another site. summaries_ended_at: when the last mail went out that says that no more will come.
alter table frondsight.sites add column aim text, add column color text,
  add column single_visits boolean not null default true, add column own_accounts boolean not null default false, add column score boolean, add column joined text[] not null default '{}',
  -- leave: payments that the site's own server sends are kept as events without their amount, because a provider tells them as well.
  add column own_payments text not null default 'count' check (own_payments in ('count', 'leave')), add column new_sites boolean not null default true,
  add column monthly_summary boolean not null default false, add column last_monthly_on date, add column summaries_ended_at timestamptz,
  add column left_out jsonb not null default '{}',
  add column shield text not null default 'auto' check (shield in ('auto', 'on', 'off')), add column shield_since timestamptz, add column shield_until timestamptz,
  add column bots jsonb not null default '{}', add column keep_totals boolean not null default true, add column convert boolean not null default false,
  add column keep_click_ids boolean not null default false;
update frondsight.sites s set keep_totals = s.retention_months is null, own_accounts = exists (select 1 from frondsight.accounts a where a.site_id = s.id);
-- How many visits were left out on a day, and why (page, address, country, host, rush), and which properties were dropped (property:its_name). Nothing else about them is kept.
create table frondsight.skipped (
  site_id text not null references frondsight.sites(id) on delete cascade,
  day date not null, why text not null, hits bigint not null default 0,
  primary key (site_id, day, why)
);

-- Where a visit happened, as close as a file of places or a header knows it. lat and lon have one decimal, about ten kilometres.
alter table frondsight.sessions add column hostname text, add column region text, add column city text, add column lat real, add column lon real, add column click_ids jsonb;
-- The visit that brought an account is deleted with age, and its source is kept with the account. So is this, or old customers would drop out of every report by country.
alter table frondsight.accounts add column country text, add column region text, add column device text, add column browser text, add column os text, add column hostname text;
-- Which sites had sent somebody before, so that the first visits from a new one can be told.
create table frondsight.seen_hosts (
  site_id text not null references frondsight.sites(id) on delete cascade,
  host text not null, first_day date not null,
  primary key (site_id, host)
);

-- What happened on a day, for the marks under a chart. key makes a note unique, whoever sends it twice.
create table frondsight.note_sources (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  kind text not null check (kind in ('github', 'gitlab', 'feed', 'hackernews', 'bluesky', 'posts')),
  settings jsonb not null default '{}', secret_enc text, enabled boolean not null default true,
  -- When the last note came through it.
  last_at timestamptz,
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index note_sources_site on frondsight.note_sources (site_id);
create table frondsight.notes (
  id bigint generated always as identity primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  -- A note is about a day, which stays that day when the site changes its time zone, or about a moment.
  day date, at timestamptz, constraint notes_when check ((day is null) <> (at is null)),
  kind text not null default 'note' check (kind in ('note', 'release', 'commit', 'mention', 'source')),
  body text not null, link text, key text check (length(key) <= 500),
  source_id uuid references frondsight.note_sources(id) on delete set null,
  made_by text not null check (made_by in ('person', 'key', 'app', 'source', 'self')),
  member_id uuid references frondsight.members(id) on delete set null,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create index notes_site on frondsight.notes (site_id, id);
create unique index notes_key on frondsight.notes (site_id, key) where key is not null;

-- Pages that bots fetched, by the hour. After ninety days what stays is a row a month ('month'), with the pages that a bot fetched most and the rest
-- together under an empty path. status is 0 when nobody said it. Neither an address nor a user agent is kept.
create table frondsight.crawls (
  site_id text not null references frondsight.sites(id) on delete cascade,
  span text not null default 'hour' check (span in ('hour', 'month')), hour timestamptz not null, bot text not null,
  proof text not null check (proof in ('list', 'name', 'signature', 'none', 'failed')),
  path text not null, status smallint not null default 0, hits bigint not null default 0,
  primary key (site_id, span, hour, bot, proof, path, status)
);
-- What was reported in the last two days, so that a server that sends something again does not count twice.
create table frondsight.crawl_ids (
  site_id text not null references frondsight.sites(id) on delete cascade,
  id text not null, at timestamptz not null default now(),
  primary key (site_id, id)
);
create index crawl_ids_at on frondsight.crawl_ids (at);
alter table frondsight.usage add column bots bigint not null default 0;

-- Names of a customer's own that lead here, so that the script comes from their address.
create table frondsight.site_names (
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null, state text not null default 'waiting' check (state in ('waiting', 'good', 'lost')), error text,
  checked_at timestamptz, good_until timestamptz, certificate_until timestamptz, try_at timestamptz not null default now(),
  -- A name that was taken away answers nobody. It stays for a week, because new names are counted.
  gone_at timestamptz,
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (site_id, name)
);
create index site_names_name on frondsight.site_names (name);
create index site_names_try on frondsight.site_names (try_at);

-- Sums that came from another tool, or of days whose visits became too old ('own'). ready: all rows have arrived.
create table frondsight.imports (
  id bigint generated always as identity primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  source text not null check (source in ('plausible', 'umami', 'csv', 'datafast', 'google', 'own')),
  file_name text,
  first_day date not null, last_day date not null check (last_day >= first_day),
  ready boolean not null default false,
  -- Which pieces of a file have arrived, so that one that is sent again does not count twice.
  pieces integer[] not null default '{}',
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index imports_site on frondsight.imports (site_id);
create unique index imports_own on frondsight.imports (site_id) where source = 'own';
create table frondsight.imported (
  id bigint generated always as identity primary key,
  import_id bigint not null references frondsight.imports(id) on delete cascade,
  site_id text not null, day date not null,
  kind text not null check (kind in ('all', 'source', 'page', 'entry', 'exit', 'country', 'region', 'city', 'device', 'browser', 'os', 'host', 'event')),
  -- Null means that it is not known, as in frondsight.sessions. Kinds 'all' and 'source' have none. rest: everything that was too small for a row of its own.
  value text, rest boolean not null default false,
  -- Only for kind 'source'. They stay in one row, so they can be filtered together and your own channel rules can be applied again.
  channel text, auto_channel text, referrer_host text, utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  visitors integer not null default 0, visits integer not null default 0, pageviews integer not null default 0,
  bounces integer not null default 0, seconds bigint not null default 0, events integer not null default 0
);
create index imported_day on frondsight.imported (site_id, kind, day);
create index imported_import on frondsight.imported (import_id);

-- Payments from others than Stripe, one account for each. The columns that both tables have mean the same as in frondsight.stripe_connections.
create table frondsight.payment_connections (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  provider text not null check (provider in ('polar', 'paddle', 'dodo', 'creem', 'woocommerce', 'shopify')),
  name text, key_enc text, key_end text, key_until timestamptz, secret_enc text, settings jsonb not null default '{}', test boolean not null default false,
  connected_at timestamptz not null default now(), asked_at timestamptz, ok_at timestamptz, error text, without text[] not null default '{}',
  stage text, after_id text, since timestamptz, counts jsonb not null default '{}', heard_at timestamptz not null default now(), heard text[] not null default '{}',
  full_at bigint, created_by uuid references frondsight.members(id) on delete set null,
  unique (site_id, provider)
);
-- What came from a provider is kept under its name. not valid: the old rows passed a stricter check, so nobody has to read them all again.
alter table frondsight.events drop constraint events_source_check,
  add constraint events_source_check check (source in ('browser', 'server', 'sync', 'stripe', 'polar', 'paddle', 'dodo', 'creem', 'woocommerce', 'shopify')) not valid;
alter table frondsight.subscriptions drop constraint subscriptions_source_check,
  add constraint subscriptions_source_check check (source in ('server', 'sync', 'stripe', 'polar', 'paddle', 'dodo', 'creem', 'woocommerce', 'shopify')) not valid;
-- A single payment can be left out for good, and a visitor who agreed to be recognised can be erased.
alter table frondsight.erased drop constraint erased_kind_check, add constraint erased_kind_check check (kind in ('account', 'user', 'customer', 'lead', 'visitor', 'payment'));

-- An amount in another currency is counted in the currency of the site, and what it was stays beside it.
alter table frondsight.events add column was numeric(16, 3), add column was_currency text;
alter table frondsight.subscriptions add column was_monthly numeric, add column was_currency text;
alter table frondsight.subscription_changes add column was_monthly numeric, add column was_currency text;
alter table frondsight.spend add column was numeric(14, 2), add column was_currency text, add column impressions bigint, add column clicks bigint;
-- Reference rates of the European Central Bank: what one euro was worth on that day.
create table frondsight.rates (day date not null, currency text not null, rate numeric not null check (rate > 0), primary key (day, currency));

-- A service outside that somebody connected: with their own sign-in, or with a key. What it answered is kept for some hours.
create table frondsight.outside (
  site_id text not null references frondsight.sites(id) on delete cascade,
  service text not null check (service in ('google_search', 'meta_ads')),
  kind text not null check (kind in ('person', 'key')),
  secret_enc text not null, settings jsonb not null default '{}', key_until timestamptz,
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now(), asked_at timestamptz, ok_at timestamptz, error text,
  primary key (site_id, service)
);
create table frondsight.outside_answers (
  site_id text not null, service text not null, question text not null, answer jsonb not null, at timestamptz not null default now(),
  primary key (site_id, service, question),
  foreign key (site_id, service) references frondsight.outside (site_id, service) on delete cascade
);
create index outside_answers_at on frondsight.outside_answers (at);

-- What people call an event, and whether it stays out of the lists. The event itself does not change.
create table frondsight.event_names (
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null, title text, note text, color text, hidden boolean not null default false,
  primary key (site_id, name)
);
create table frondsight.segments (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null, filters jsonb not null, position integer not null default 0,
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index segments_site on frondsight.segments (site_id, position);
alter table frondsight.funnels add column off_at timestamptz;

-- Pages for people without an account. The id is the secret, and shows names the parts that they see.
create table frondsight.shares (
  id text primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  kind text not null default 'page' check (kind in ('page', 'widget', 'year')),
  name text not null, shows text[] not null, settings jsonb not null default '{}', password_hash text, expires_at timestamptz,
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now(), seen_at timestamptz, views bigint not null default 0
);
create index shares_site on frondsight.shares (site_id);

-- Alerts for what happens, with words and places of their own. to_whom: { slack, members, hooks, phones }, empty for where all alerts of the site go.
-- People stand there with their id and never with an address, and whether they may still see the site is asked before each message.
alter table frondsight.alert_rules drop constraint alert_rules_kind_check, add constraint alert_rules_kind_check check (kind in ('stuck', 'quiet', 'event', 'payment', 'trial', 'traffic', 'likely', 'shield', 'broken')),
  add column subject text, add column body text, add column to_whom jsonb not null default '{}';
-- What was sent, one row for each message and place (slack, mail:<member>, hook:<id>, phone:<member>), so a second try goes only where the first one failed.
-- A message without a rule is a row as well, and what was sent stays when its rule goes. about: what it says, emptied after thirty days. The row goes after ninety.
create table frondsight.sent (
  id bigint generated always as identity primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  rule_id uuid references frondsight.alert_rules(id) on delete set null,
  kind text not null, key text not null, place text not null, account_id text, event_id bigint, about jsonb,
  at timestamptz not null default now(), delivered_at timestamptz,
  -- try_at: when to try next. Empty when it has arrived, or when nobody tries any more.
  attempts integer not null default 0, try_at timestamptz default now(), last_error text,
  unique (site_id, key, place)
);
create index sent_site on frondsight.sent (site_id, at);
create index sent_try on frondsight.sent (try_at) where try_at is not null;
create index sent_event on frondsight.sent (event_id) where event_id is not null;
-- Events that a rule waits for. Whoever stores one puts it here in the same transaction, so none is missed, also when a slow one ends after a quick one.
create table frondsight.alert_queue (
  id bigint generated always as identity primary key,
  site_id text not null references frondsight.sites(id) on delete cascade,
  event_id bigint not null, at timestamptz not null default now()
);
create index alert_queue_site on frondsight.alert_queue (site_id, id);
create table frondsight.hooks (
  id uuid primary key default gen_random_uuid(),
  site_id text not null references frondsight.sites(id) on delete cascade,
  name text not null, url_enc text not null, secret_enc text not null, enabled boolean not null default true,
  failing_since timestamptz, last_at timestamptz, last_error text,
  created_by uuid references frondsight.members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index hooks_site on frondsight.hooks (site_id);
-- Who does not want a kind of mail about a site any more. The address is kept as a hash with a key of the install, so nobody can guess it from here.
create table frondsight.mail_stops (
  site_id text not null references frondsight.sites(id) on delete cascade,
  kind text not null, address_hash text not null, at timestamptz not null default now(),
  primary key (site_id, kind, address_hash)
);
-- Phones and browsers that somebody wants messages on. Whoever knows their address and keys could write to them, so these are encrypted, and a hash finds the row.
create table frondsight.push_devices (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references frondsight.members(id) on delete cascade,
  -- short: say only that there is something new, because others can read a locked screen.
  endpoint_hash text not null unique, address_enc text not null, name text not null, short boolean not null default false,
  created_at timestamptz not null default now(), ok_at timestamptz, failed_since timestamptz
);
create index push_devices_member on frondsight.push_devices (member_id);

-- A key belongs to one site, as before: read or write. Or it is a token of a workspace, which opens all of its sites or some, and names what it may do.
alter table frondsight.api_keys alter column site_id drop not null, add column workspace_id uuid references frondsight.workspaces(id) on delete cascade,
  add column sites text[] check (cardinality(sites) > 0), add column rights text[], add column uses bigint not null default 0, add column expires_at timestamptz,
  -- A key that was made with another one ends with it.
  add column made_with uuid references frondsight.api_keys(id) on delete cascade,
  -- After a renewal the secret from before goes on working until then.
  add column old_hash text, add column old_until timestamptz,
  drop constraint api_keys_kind_check, add constraint api_keys_kind_check check (kind in ('write', 'read', 'token')),
  add constraint api_keys_place check (case kind when 'token' then workspace_id is not null and site_id is null else site_id is not null and workspace_id is null end);
create index api_keys_workspace on frondsight.api_keys (workspace_id) where workspace_id is not null;
create unique index api_keys_old on frondsight.api_keys (old_hash) where old_hash is not null;
create index api_keys_made_with on frondsight.api_keys (made_with) where made_with is not null;
-- sites: some of the workspace's. Without it a connection reads its one site, or all of them.
alter table frondsight.oauth_grants add column sites text[] check (cardinality(sites) > 0), add column rights text[];
alter table frondsight.oauth_clients add column secret_hash text, add column checked_at timestamptz;
-- Signing in on a machine without a browser: it shows a code, and somebody types that code where they are signed in. Both codes are kept as hashes.
create table frondsight.oauth_devices (
  -- asks: the sites and rights that it wants.
  device_hash text primary key, user_hash text not null unique, asks jsonb not null default '{}', refused_at timestamptz,
  client_id text not null references frondsight.oauth_clients(id) on delete cascade,
  grant_id uuid references frondsight.oauth_grants(id) on delete cascade,
  asked_at timestamptz, expires_at timestamptz not null
);
-- What keys and connected apps changed. Kept for ninety days. about has names of fields and numbers, never the id of an account, a user or a visitor.
create table frondsight.changes (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references frondsight.workspaces(id) on delete cascade,
  -- When a site goes, what was changed there stays without saying where.
  site_id text references frondsight.sites(id) on delete set null, at timestamptz not null default now(),
  by_kind text not null check (by_kind in ('key', 'app')), by_id uuid, by_name text not null, what text not null, about jsonb not null default '{}'
);
create index changes_workspace on frondsight.changes (workspace_id, at desc);
create index changes_site on frondsight.changes (site_id) where site_id is not null;

-- only_sites: somebody who is in for these sites alone. Null for every site, also for those to come. An admin is always in for all of them.
-- The owner cannot be removed by the others.
alter table frondsight.workspaces add column owner_id uuid references frondsight.members(id) on delete set null, add column self_lifted_at timestamptz;
update frondsight.workspaces w set owner_id = (select p.member_id from frondsight.workspace_members p where p.workspace_id = w.id and p.role = 'admin' order by p.created_at, p.member_id limit 1);
alter table frondsight.workspace_members drop constraint workspace_members_role_check, add constraint workspace_members_role_check check (role in ('admin', 'editor', 'viewer')), add column only_sites text[] check (cardinality(only_sites) > 0),
  add constraint workspace_members_only_sites check (role <> 'admin' or only_sites is null);
alter table frondsight.invitations drop constraint invitations_role_check, add constraint invitations_role_check check (role in ('admin', 'editor', 'viewer')), add column only_sites text[] check (cardinality(only_sites) > 0),
  add constraint invitations_only_sites check (role <> 'admin' or only_sites is null);
-- Whoever signs in with a link or with Google needs no password. prefs: the order of their sites, their periods, what they have read.
alter table frondsight.members alter column password_hash drop not null, add column prefs jsonb not null default '{}';
create table frondsight.member_logins (
  provider text not null, subject text not null,
  member_id uuid not null references frondsight.members(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index member_logins_member on frondsight.member_logins (member_id);
-- browser_hash: the browser that asked for the link. confirm: a large step of somebody without a password, and about says which.
alter table frondsight.mail_links drop constraint mail_links_kind_check, add constraint mail_links_kind_check check (kind in ('signup', 'reset', 'email', 'signin', 'confirm')), add column browser_hash text, add column about jsonb;

-- How likely an account is to pay, from 1 to 5, and the signs that say so.
alter table frondsight.accounts add column score smallint, add column score_why jsonb;

-- Small work in the background for one site, or for the whole install when there is no site.
create table frondsight.chores (
  id text not null, site_id text references frondsight.sites(id) on delete cascade,
  last_at timestamptz, ok_at timestamptz, next_at timestamptz not null default now(), failed integer not null default 0, error text, state jsonb not null default '{}'
);
create unique index chores_once on frondsight.chores (id, coalesce(site_id, ''));
create index chores_site on frondsight.chores (site_id) where site_id is not null;
create index chores_next on frondsight.chores (next_at);

-- What takes up the plan: how many of what kind, and the names that came most, for each day in UTC. Only for days that are over. Kept for sixty-two days.
create table frondsight.usage_sites (
  site_id text not null references frondsight.sites(id) on delete cascade,
  day date not null, kinds jsonb not null, names jsonb not null,
  primary key (site_id, day)
);
`,
  },
  {
    id: "013_notes_and_imports",
    sql: /* sql */ `
-- When something was asked for notes, when it last answered, and how far it is. word: what in a post was looked for. link_id: the tagged link of a post.
alter table frondsight.note_sources add column asked_at timestamptz, add column ok_at timestamptz, add column error text, add column state jsonb not null default '{}';
alter table frondsight.notes add column link_id uuid references frondsight.links(id) on delete set null, add column word text;
-- Finds a post on all sites when it is gone.
create index notes_links on frondsight.notes (link collate "C") where link is not null;
-- days: which ones count from this import, and null means all of them. rows: how much room it takes up. secret_enc: the sealed key while something is read with it.
-- The name of a file is not kept, because people put names into it.
alter table frondsight.imports add column days datemultirange, add column rows integer not null default 0, add column timezone text,
  add column secret_enc text, add column state jsonb not null default '{}', add column error text, drop column file_name;
`,
  },
  {
    id: "014_other_payments",
    sql: /* sql */ `
-- When a provider said last how a subscription is. Messages come in any order, and older news never replaces newer.
alter table frondsight.subscriptions add column told_at timestamptz;
`,
  },
  {
    id: "015_alerts",
    sql: /* sql */ `
-- What a rule waits for, so that whoever stores an event sees at once whether anybody wants to hear of it: names of events, pages, and $payment for whatever has an amount.
alter table frondsight.alert_rules add column awaits text[] not null default '{}';
create index alert_rules_site on frondsight.alert_rules (site_id);
-- An event that is written anew has a new number, and by its key it is still the same. told: the rules that have spoken about it. A row stays for two days after it was looked at, so nobody hears of anything twice.
alter table frondsight.alert_queue add column key text, add column told uuid[] not null default '{}', add column done_at timestamptz;
create unique index alert_queue_key on frondsight.alert_queue (site_id, key);
create index alert_queue_open on frondsight.alert_queue (site_id, id) where done_at is null;
create index alert_queue_event on frondsight.alert_queue (event_id);
-- rule: what the rule was called when it was sent. events: how many happenings one message is about.
alter table frondsight.sent add column rule text, add column events integer not null default 1;
create index sent_rule on frondsight.sent (rule_id, at) where rule_id is not null;
create index sent_account on frondsight.sent (site_id, account_id) where account_id is not null;
-- What went out before there was such a list, so that nothing of it is lost from sight.
insert into frondsight.sent (site_id, rule_id, rule, kind, key, place, account_id, at, delivered_at, attempts, try_at, last_error)
  select f.site_id, f.rule_id, r.name, r.kind, 'before:' || f.id, 'before', f.account_id, f.fired_at, f.delivered_at, f.attempts, null, f.last_error
  from frondsight.alert_firings f join frondsight.alert_rules r on r.id = f.rule_id where f.fired_at > now() - interval '90 days' and (f.delivered_at is not null or f.fired_at < now() - interval '1 day');
-- A program can want to hear when an account is erased.
alter table frondsight.hooks add column erased boolean not null default false;
-- Who gets the numbers of the day before every morning, about which sites, and at what hour of their own.
create table frondsight.mornings (
  member_id uuid primary key references frondsight.members(id) on delete cascade,
  hour smallint not null check (hour between 0 and 23), timezone text not null, sites text[] not null check (cardinality(sites) > 0),
  way text not null check (way in ('mail', 'phone')), next_at timestamptz not null, sent_at timestamptz, last_error text
);
create index mornings_next on frondsight.mornings (next_at);
`,
  },
  {
    id: "016_names",
    sql: /* sql */ `
-- What the last look at a name found, so that the page can say it. absent_at: a look after it was entered saw that it did not lead
-- here yet, so whoever made it lead here since then can change the domain. asked_at: when a new certificate was let through last.
-- waits: what it waits for instead, "room" among too many others or "rest" after one that did not come. misses: how many in a row
-- did not. seen_at: the last visit through it.
alter table frondsight.site_names add column found jsonb not null default '{}', add column absent_at timestamptz, add column asked_at timestamptz,
  add column waits text check (waits in ('room', 'rest')), add column misses smallint not null default 0, add column seen_at timestamptz;
-- A name belongs to one site. Many can wait for the same one, or whoever types a name first would keep it from its owner.
create unique index site_names_owner on frondsight.site_names (name) where state <> 'waiting' and gone_at is null;
create index site_names_asked on frondsight.site_names (asked_at) where asked_at is not null;
`,
  },
  {
    id: "017_roles",
    sql: /* sql */ `
-- Where an invitation leads to: a path of ours that begins with a site it opens.
alter table frondsight.invitations add column opens text;
-- The picture of a site, from its own domain. In a table of its own, so that no question for a site carries it. host: where it was asked for. Without a body there was none.
create table frondsight.site_icons (
  site_id text primary key references frondsight.sites(id) on delete cascade,
  host text not null, type text, body bytea, asked_at timestamptz not null default now(), check ((type is null) = (body is null))
);
-- Keys do no more than whoever made them may do now. Those of people who left or were lowered before that go on as they did, so nobody is written down as their maker.
update frondsight.api_keys k set created_by = null where created_by is not null and site_id is not null and not exists (
  select 1 from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id where s.id = k.site_id and p.member_id = k.created_by and (p.role = 'admin' or k.kind = 'read')
);
-- A workspace that was made since there are owners has none yet, and one belongs to somebody who is no admin there any more.
update frondsight.workspaces w set owner_id = (select p.member_id from frondsight.workspace_members p where p.workspace_id = w.id and p.role = 'admin' order by p.created_at, p.member_id limit 1)
  where not exists (select 1 from frondsight.workspace_members p where p.workspace_id = w.id and p.member_id = w.owner_id and p.role = 'admin');
-- What somebody's Google account shows at a site goes by the domains that the site has today. One that is added from now on waits for whoever connected it.
update frondsight.outside o set settings = o.settings || jsonb_build_object('hosts', to_jsonb(s.hostnames)) from frondsight.sites s where s.id = o.site_id and o.service = 'google_search';
-- What somebody made is asked for by its sites. It comes last, because no key can be noted as used until all of this is through.
create index api_keys_site on frondsight.api_keys (site_id) where site_id is not null;
`,
  },
  {
    id: "018_arrivals",
    sql: /* sql */ `
-- ended: somebody signed out in this visit, so what comes next from the same browser is another one.
alter table frondsight.sessions add column ended boolean not null default false;
-- is_user: this account is one user, under the same id. People do not share accounts here, or nobody has said which one they are in.
alter table frondsight.accounts add column is_user boolean not null default false;
-- accounts_fixed: somebody has said in the settings whether several people share an account here, so nothing that arrives changes own_accounts.
alter table frondsight.sites add column accounts_fixed boolean not null default false;
-- An account that has only the number of its customer at Stripe was made by a payment, and says nothing about whether people share accounts.
update frondsight.sites s set own_accounts = false where own_accounts and not exists (select 1 from frondsight.accounts a where a.site_id = s.id and not starts_with(a.id, 'cus_'));
-- Until now nothing set this on a site that was added later. People share accounts where somebody is in one with an id of its own that no payment made.
update frondsight.sites s set own_accounts = true where not own_accounts and exists (select 1 from frondsight.users u where u.site_id = s.id and u.account_id <> u.id and not starts_with(u.account_id, 'buyer_')
  and not exists (select 1 from frondsight.stripe_customers c where c.site_id = s.id and c.customer_id = u.account_id));
-- Domains that were turned away are counted in "skipped" now, with everything else that is not stored.
delete from frondsight.signals where kind = 'host';
`,
  },
  {
    id: "019_payments",
    sql: /* sql */ `
-- What was called off and taken back again: both moments of each time, the oldest first. The second one is empty when it had ended in between.
alter table frondsight.subscriptions add column kept timestamptz[];
-- free: subscriptions in Stripe that began without a payment. Their first one with money is new, whatever Stripe calls it.
alter table frondsight.stripe_customers add column free text[];
create index stripe_customers_account on frondsight.stripe_customers (site_id, account_id);
-- When all of its past is read once more. The rules changed that say which payment is new, so every connection of before does that once, each at another time of the next day.
alter table frondsight.stripe_connections add column again_at timestamptz default now() + random() * interval '1 day';
alter table frondsight.payment_connections add column again_at timestamptz default now() + random() * interval '1 day';
-- The page that buyers come back to can have the number of the checkout in its address. key is a hash of it, visit what the script calls the page view, and customer_id and user_id whom the payment named. named says that it named the account itself as well. Whoever comes second finds both. It is kept for three days.
create table frondsight.checkouts (
  site_id text not null references frondsight.sites(id) on delete cascade,
  key text not null,
  visit text,
  customer_id text,
  user_id text,
  named boolean not null default false,
  at timestamptz not null default now(),
  primary key (site_id, key)
);
create index checkouts_at on frondsight.checkouts (at);
-- A table of the shop's own can say what any provider calls a subscription or a customer now, and not only what Stripe does. Beside one of the others such a subscription counted twice. Those tables are read once more from their start, and then it does not.
update frondsight.sources s set version = version + 1 where (s.mapping ? 'subscriptions' or jsonb_path_exists(s.mapping, '$.accounts[*].stripe_customer')) and exists (select 1 from frondsight.payment_connections p where p.site_id = s.site_id);
update frondsight.source_cursors c set cursor_ts = null, cursor_id = '' from frondsight.sources s where s.id = c.source_id and exists (select 1 from frondsight.payment_connections p where p.site_id = s.site_id)
  and c.stream in (select name #>> '{}' from jsonb_path_query(s.mapping, '$.subscriptions[*].name') name union all select name #>> '{}' from jsonb_path_query(s.mapping, '$.accounts[*] ? (exists (@.stripe_customer)).name') name);
`,
  },
  {
    id: "020_products",
    sql: /* sql */ `
-- One account at a payment provider can sell for several sites. sold: every product that was seen there so far, by its id, with its name. chosen: which of them count at this site, as {"products": [], "not": [], "nameless": true}, or null when all do. A product in neither list came later.
alter table frondsight.stripe_connections add column chosen jsonb, add column sold jsonb not null default '{}';
alter table frondsight.payment_connections add column chosen jsonb, add column sold jsonb not null default '{}';
`,
  },
  {
    id: "021_who_connected",
    sql: /* sql */ `
-- Who gave the key of Stripe, as it is kept for every other provider. An account can sell for sites that not everybody may open, so its list of products is for them, and for whoever is in for every site.
alter table frondsight.stripe_connections add column created_by uuid references frondsight.members(id) on delete set null;
`,
  },
  {
    id: "022_server",
    sql: /* sql */ `
-- usual: how many visits ten minutes bring in each of the 168 hours of a week in UTC, worked out once a night. removing: visits or events that somebody takes out of the reports, and how far that is.
alter table frondsight.sites add column usual real[], add column removing jsonb;
`,
  },
  {
    id: "023_totals",
    sql: /* sql */ `
-- Visits from before gone_until are gone, or going right now, and the totals of those days take their place. It is a moment and not a day, so another time zone changes nothing about it.
alter table frondsight.sites add column gone_until timestamptz;
-- Visits from before lost_until are gone too, and not every one of those days has totals. Who came on the others is not known, which is not the same as nobody.
alter table frondsight.sites add column lost_until timestamptz;
-- redo_from: totals of finished days whose visits are still there have to be made anew from this day on. Only the row 'own' has it.
alter table frondsight.imports add column redo_from date;
-- Who may see a total of an event: null for everybody. A shared page tells only what the browser sent, and what a payment or a subscription told is for whoever may see accounts.
alter table frondsight.imported add column seen_by text check (seen_by in ('share', 'members', 'money'));

-- Notes the first day whose totals are no longer right. The database does it, because an import, a refund, somebody who is erased and many others change what happened long ago, and
-- one of them would be forgotten. It happens when the change is committed, so nobody holds the row while they wait for something else, and it costs nothing for what happens now.
create function frondsight.redo_totals() returns trigger language plpgsql set search_path = pg_catalog as $$
declare own frondsight.imports; zone text; gone timestamptz; at timestamptz; site text; behind int := 0; begins date;
begin
  if tg_table_name = 'sites' then site := new.id; elsif tg_op = 'DELETE' then site := old.site_id; else site := new.site_id; end if;
  if not exists (select 1 from frondsight.imports where site_id = site and source = 'own') then return null; end if;
  if tg_table_name = 'sessions' then
    at := case tg_op when 'DELETE' then old.started_at when 'INSERT' then new.started_at else least(old.started_at, new.started_at) end;
  elsif tg_table_name = 'events' then
    -- It counts for the visit that it belongs to, which may have begun the day before.
    at := case tg_op when 'DELETE' then old.ts when 'INSERT' then new.ts else least(old.ts, new.ts) end; behind := 1;
  elsif tg_table_name = 'accounts' then
    select min(s.started_at) into at from frondsight.sessions s where s.site_id = site and s.account_id = new.id;
    if at is null then return null; end if;
  end if;
  -- Days whose visits are gone stay as they are. That is most of what is ever deleted, so it is asked before anybody waits.
  select s.gone_until into gone from frondsight.sites s where s.id = site;
  if tg_table_name in ('sessions', 'events') and at < gone then return null; end if;
  -- Whoever makes totals right now is waited for. What happened after they looked is made anew then.
  select * into own from frondsight.imports where site_id = site and source = 'own' for update;
  select s.timezone, s.gone_until into zone, gone from frondsight.sites s where s.id = site;
  if tg_table_name in ('sessions', 'events') and at < gone then return null; end if;
  begins := greatest(coalesce((at at time zone zone)::date - behind, own.first_day), upper(own.days), own.first_day);
  update frondsight.imports set redo_from = begins where id = own.id and begins <= last_day and (redo_from is null or redo_from > begins);
  return null;
end $$;
create constraint trigger redo_totals_new after insert on frondsight.sessions deferrable initially deferred for each row when (new.started_at < now() - interval '2 days') execute function frondsight.redo_totals();
create constraint trigger redo_totals_changed after update of visitor_id, user_id, account_id, started_at, last_at, pageviews, custom_events, entry_path, exit_path, channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os on frondsight.sessions deferrable initially deferred for each row when (old.started_at < now() - interval '2 days') execute function frondsight.redo_totals();
create constraint trigger redo_totals_gone after delete on frondsight.sessions deferrable initially deferred for each row when (old.started_at < now() - interval '2 days') execute function frondsight.redo_totals();
create constraint trigger redo_totals_new after insert on frondsight.events deferrable initially deferred for each row when (new.ts < now() - interval '2 days') execute function frondsight.redo_totals();
create constraint trigger redo_totals_changed after update of ts, name, path, session_id, visitor_id, user_id, account_id on frondsight.events deferrable initially deferred for each row when (least(old.ts, new.ts) < now() - interval '2 days') execute function frondsight.redo_totals();
create constraint trigger redo_totals_gone after delete on frondsight.events deferrable initially deferred for each row when (old.ts < now() - interval '2 days') execute function frondsight.redo_totals();
create constraint trigger redo_totals_left_out after update of excluded on frondsight.accounts deferrable initially deferred for each row when (old.excluded is distinct from new.excluded) execute function frondsight.redo_totals();
-- Every day is cut anew.
create constraint trigger redo_totals_zone after update of timezone on frondsight.sites deferrable initially deferred for each row when (old.timezone is distinct from new.timezone) execute function frondsight.redo_totals();
-- Until now nothing was written down when visits went. Where they reach right up to the day from which they are kept, there were older ones.
update frondsight.sites s set lost_until = now() - make_interval(months => s.retention_months) where s.retention_months > 0
  and exists (select 1 from frondsight.sessions v where v.site_id = s.id and v.started_at < now() - make_interval(months => s.retention_months) + interval '2 days');
`,
  },
];
