create table if not exists public.autobot_connector_requests (
  id uuid primary key default gen_random_uuid(),
  provider_name text not null check (provider_name = 'cj'),
  program_id uuid not null references public.affiliate_programs(id) on delete restrict,
  publisher_cid text not null check (publisher_cid ~ '^[0-9]{4,20}$'),
  advertiser_id text not null check (advertiser_id ~ '^[0-9]+$'),
  advertiser_name text not null,
  feed_id text not null check (feed_id ~ '^[0-9]+$'),
  feed_name text not null,
  destination_country_code text not null check (destination_country_code ~ '^[A-Z]{2}$'),
  status text not null default 'pending_review' check (status in ('pending_review','approved','rejected','cancelled')),
  verification jsonb not null default '{}'::jsonb check (jsonb_typeof(verification) = 'object'),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_name, advertiser_id, feed_id, destination_country_code)
);
create index if not exists autobot_connector_requests_status_idx
  on public.autobot_connector_requests(status, created_at desc);
alter table public.autobot_connector_requests enable row level security;
revoke all on public.autobot_connector_requests from anon, authenticated;
grant all on public.autobot_connector_requests to service_role;
