begin;
create table public.affiliate_program_terms (
  id uuid primary key default gen_random_uuid(),
  affiliate_program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  verification_status text not null default 'needs_review'
    check (verification_status in ('needs_review','verified','rejected')),
  source_url text not null check (source_url ~* '^https?://'),
  terms_name text not null,
  terms_version text,
  reviewed_at timestamptz not null default now(),
  expires_at timestamptz,
  terms_data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(terms_data) = 'object'),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (affiliate_program_id)
);
create index affiliate_program_terms_program_status_idx
  on public.affiliate_program_terms (affiliate_program_id, verification_status);
create trigger set_affiliate_program_terms_updated_at
  before update on public.affiliate_program_terms
  for each row execute function public.set_updated_at();
alter table public.affiliate_program_terms enable row level security;
create policy "Admins manage affiliate program terms"
  on public.affiliate_program_terms
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
grant select, insert, update, delete on public.affiliate_program_terms to authenticated;
commit;
