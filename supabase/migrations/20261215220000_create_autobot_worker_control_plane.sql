create table if not exists public.autobot_runs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null check (job_type in ('sourcing','price_refresh','validation','publication')),
  provider_name text,
  status text not null default 'queued' check (status in ('queued','running','succeeded','partial','failed','blocked')),
  target_count integer not null default 0 check (target_count >= 0),
  records_read integer not null default 0 check (records_read >= 0),
  records_created integer not null default 0 check (records_created >= 0),
  records_updated integer not null default 0 check (records_updated >= 0),
  records_failed integer not null default 0 check (records_failed >= 0),
  eligible_count integer not null default 0 check (eligible_count >= 0),
  shortfall integer not null default 0 check (shortfall >= 0),
  report jsonb not null default '{}'::jsonb check (jsonb_typeof(report) = 'object'),
  error_summary text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists autobot_runs_created_at_idx on public.autobot_runs(created_at desc);
create index if not exists autobot_runs_job_type_status_idx on public.autobot_runs(job_type,status,created_at desc);
alter table public.autobot_runs enable row level security;
revoke all on public.autobot_runs from anon, authenticated;
grant all on public.autobot_runs to service_role;

create table if not exists public.autobot_connectors (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  network text not null,
  access_mode text not null check (access_mode in ('api','feed')),
  authorization_status text not null default 'pending' check (authorization_status in ('pending','approved','suspended','revoked')),
  affiliate_program_id uuid references public.affiliate_programs(id) on delete restrict,
  affiliate_account_id uuid references public.affiliate_accounts(id) on delete restrict,
  credential_secret_name text,
  enabled boolean not null default false,
  capabilities jsonb not null default '[]'::jsonb check (jsonb_typeof(capabilities) = 'array'),
  last_success_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (enabled = false or (authorization_status = 'approved' and affiliate_program_id is not null and affiliate_account_id is not null and credential_secret_name is not null))
);
create index if not exists autobot_connectors_enabled_idx on public.autobot_connectors(enabled,authorization_status);
alter table public.autobot_connectors enable row level security;
revoke all on public.autobot_connectors from anon, authenticated;
grant all on public.autobot_connectors to service_role;

create table if not exists public.autobot_schedule_config (
  job_type text primary key check (job_type in ('sourcing','price_refresh')),
  interval_hours integer not null check (interval_hours in (6,12)),
  enabled boolean not null default false,
  target_count integer not null default 50 check (target_count between 1 and 500),
  last_started_at timestamptz,
  next_run_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.autobot_schedule_config enable row level security;
revoke all on public.autobot_schedule_config from anon, authenticated;
grant all on public.autobot_schedule_config to service_role;
insert into public.autobot_schedule_config(job_type,interval_hours,enabled,target_count)
values ('sourcing',12,false,50),('price_refresh',6,false,50)
on conflict (job_type) do update set interval_hours=excluded.interval_hours,target_count=excluded.target_count;