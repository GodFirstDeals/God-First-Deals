create table if not exists public.autobot_candidate_staging (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references public.autobot_runs(id) on delete set null,
  connector_id uuid references public.autobot_connectors(id) on delete restrict,
  provider_name text not null,
  program_id uuid not null references public.affiliate_programs(id) on delete restrict,
  account_id uuid not null references public.affiliate_accounts(id) on delete restrict,
  external_product_id text not null,
  idempotency_key text not null unique,
  candidate_data jsonb not null check (jsonb_typeof(candidate_data) = 'object'),
  affiliate_data jsonb not null check (jsonb_typeof(affiliate_data) = 'object'),
  validation_result jsonb not null check (jsonb_typeof(validation_result) = 'object'),
  stage_status text not null default 'held' check (stage_status in ('draft','held','rejected')),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists autobot_candidate_staging_status_idx on public.autobot_candidate_staging(stage_status,last_seen_at desc);
create index if not exists autobot_candidate_staging_provider_idx on public.autobot_candidate_staging(provider_name,external_product_id);
alter table public.autobot_candidate_staging enable row level security;
revoke all on public.autobot_candidate_staging from anon, authenticated;
grant all on public.autobot_candidate_staging to service_role;