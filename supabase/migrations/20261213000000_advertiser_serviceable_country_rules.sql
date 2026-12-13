begin;

-- Advertiser-level serviceable-country allowlist. Rows are created only from
-- verified programme terms/API evidence; an empty set means no advertiser-level
-- restriction has been captured yet, so product-country delivery evidence
-- remains mandatory as before.
create table public.affiliate_program_service_areas (
  id uuid primary key default gen_random_uuid(),
  affiliate_program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  country_id uuid not null references public.countries(id) on delete restrict,
  verification_status text not null default 'needs_review'
    check (verification_status in ('needs_review','verified','rejected')),
  source_url text,
  verified_at timestamptz,
  expires_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (affiliate_program_id, country_id),
  check (source_url is null or source_url ~* '^https?://'),
  check (
    (verification_status = 'verified' and source_url is not null
      and verified_at is not null and verified_at <= now()
      and (expires_at is null or expires_at > now()))
    or verification_status <> 'verified'
  )
);

create index affiliate_program_service_areas_program_country_idx
  on public.affiliate_program_service_areas (affiliate_program_id, country_id, verification_status);

create trigger set_affiliate_program_service_areas_updated_at
  before update on public.affiliate_program_service_areas
  for each row execute function public.set_updated_at();

alter table public.affiliate_program_service_areas enable row level security;

create policy "Admins manage advertiser service areas"
  on public.affiliate_program_service_areas for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete
  on public.affiliate_program_service_areas to authenticated;

-- When an advertiser's verified allowlist is recorded, immediately deactivate
-- any existing offers outside that allowlist. Product records are retained.
create or replace function public.enforce_affiliate_program_service_area()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_program_id uuid;
begin
  v_program_id := coalesce(new.affiliate_program_id, old.affiliate_program_id);

  if exists (
    select 1
    from public.affiliate_program_service_areas a
    where a.affiliate_program_id = v_program_id
      and a.verification_status = 'verified'
      and a.verified_at <= now()
      and (a.expires_at is null or a.expires_at > now())
  ) then
    update public.product_offers o
       set is_active = false, updated_at = now()
     where o.affiliate_program_id = v_program_id
       and not exists (
         select 1
         from public.affiliate_program_service_areas a
         where a.affiliate_program_id = v_program_id
           and a.country_id = o.country_id
           and a.verification_status = 'verified'
           and a.verified_at <= now()
           and (a.expires_at is null or a.expires_at > now())
       );
  end if;

  return coalesce(new, old);
end;
$$;

create trigger enforce_program_service_area_after_change
  after insert or update or delete on public.affiliate_program_service_areas
  for each row execute function public.enforce_affiliate_program_service_area();

-- Reject future offer creation/activation outside a verified advertiser allowlist.
create or replace function public.check_offer_program_service_area()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.is_active is true and exists (
    select 1
    from public.affiliate_program_service_areas a
    where a.affiliate_program_id = new.affiliate_program_id
      and a.verification_status = 'verified'
      and a.verified_at <= now()
      and (a.expires_at is null or a.expires_at > now())
  ) and not exists (
    select 1
    from public.affiliate_program_service_areas a
    where a.affiliate_program_id = new.affiliate_program_id
      and a.country_id = new.country_id
      and a.verification_status = 'verified'
      and a.verified_at <= now()
      and (a.expires_at is null or a.expires_at > now())
  ) then
    raise exception 'This advertiser is not verified as serviceable in the selected country.';
  end if;

  return new;
end;
$$;

create trigger check_offer_program_service_area_before_write
  before insert or update of affiliate_program_id, country_id, is_active
  on public.product_offers
  for each row execute function public.check_offer_program_service_area();

revoke all on function public.enforce_affiliate_program_service_area() from public, anon, authenticated;
revoke all on function public.check_offer_program_service_area() from public, anon, authenticated;

commit;
