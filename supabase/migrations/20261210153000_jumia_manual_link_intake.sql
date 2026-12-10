begin;

alter table public.product_offers
  add column product_match_status text not null default 'unverified'
    check (product_match_status in ('unverified', 'matched', 'rejected')),
  add column product_match_verified_at timestamptz,
  add column product_match_product_id text,
  add column affiliate_link_submitted_at timestamptz,
  add column affiliate_link_submitted_by uuid references auth.users(id) on delete set null,
  add constraint product_offer_match_timestamp_check
    check (
      (product_match_status = 'matched' and product_match_verified_at is not null
        and product_match_product_id is not null)
      or
      (product_match_status <> 'matched')
    );

create table public.manual_affiliate_link_intakes (
  id uuid primary key default gen_random_uuid(),
  product_offer_id uuid references public.product_offers(id) on delete set null,
  product_id uuid references public.products(id) on delete set null,
  candidate_product_url text not null check (candidate_product_url ~* '^https://www\.jumia\.com\.ng/'),
  source_sku text not null check (source_sku ~ '^[A-Z0-9][A-Z0-9_-]{4,63}$'),
  affiliate_url text not null check (affiliate_url ~* '^https://(jmia\.io|jforce\.jumia\.com\.ng)/'),
  resolved_destination_url text check (
    resolved_destination_url is null
    or resolved_destination_url ~* '^https://www\.jumia\.com\.ng/'
  ),
  candidate_product_id text,
  resolved_product_id text,
  match_status text not null
    check (match_status in ('matched', 'rejected', 'unverified')),
  reason text not null,
  submitted_by uuid not null references auth.users(id) on delete restrict,
  submitted_at timestamptz not null default now(),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  check (match_status <> 'matched' or (
    resolved_destination_url is not null
    and candidate_product_id is not null
    and candidate_product_id = resolved_product_id
    and verified_at is not null
  )),
  check (match_status <> 'rejected' or (
    resolved_destination_url is not null
    and candidate_product_id is not null
    and resolved_product_id is not null
    and candidate_product_id <> resolved_product_id
  ))
);

create index manual_affiliate_link_intakes_offer_created_idx
  on public.manual_affiliate_link_intakes (product_offer_id, created_at desc);

alter table public.manual_affiliate_link_intakes enable row level security;

create policy "Admins can read manual affiliate link intake history"
  on public.manual_affiliate_link_intakes
  for select to authenticated
  using (public.is_admin());

revoke all on public.manual_affiliate_link_intakes from anon, authenticated;
grant select on public.manual_affiliate_link_intakes to authenticated;

create function public.record_jumia_manual_link_intake(
  p_offer_id uuid,
  p_candidate_url text,
  p_sku text,
  p_affiliate_url text,
  p_resolved_url text,
  p_match_status text,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_product_id uuid;
  v_candidate_match text[];
  v_resolved_match text[];
  v_intake_id uuid;
begin
  if v_user_id is null or not public.is_admin() then
    raise exception 'Administrator access is required.';
  end if;

  if p_match_status is null or p_match_status not in ('matched', 'rejected', 'unverified') then
    raise exception 'Unsupported product match status.';
  end if;

  if p_candidate_url is null
     or p_candidate_url !~* '^https://www\.jumia\.com\.ng/[^[:space:]]+\.html([?#].*)?$' then
    raise exception 'Candidate must be a Jumia Nigeria product URL.';
  end if;

  if p_affiliate_url is null
     or p_affiliate_url !~* '^https://(jmia\.io|jforce\.jumia\.com\.ng)/[^[:space:]]+' then
    raise exception 'Affiliate URL must use an approved HTTPS JForce host.';
  end if;

  if p_sku is null or p_sku !~ '^[A-Z0-9][A-Z0-9_-]{4,63}$' then
    raise exception 'A valid Jumia SKU is required.';
  end if;

  v_candidate_match := regexp_match(
    split_part(split_part(p_candidate_url, '?', 1), '#', 1),
    '-((mpg|[a-z]{2,5})[a-z0-9]{5,})\.html$',
    'i'
  );
  if v_candidate_match is null then
    raise exception 'Candidate URL has no recognized Jumia product identifier.';
  end if;

  select po.product_id
    into v_product_id
  from public.product_offers po
  join public.countries c on c.id = po.country_id
  join public.affiliate_programs ap on ap.id = po.affiliate_program_id
  join public.products p on p.id = po.product_id
  where po.id = p_offer_id
    and c.code = 'NG'
    and lower(ap.network) = 'jumia'
    and po.is_active
    and p.status = 'draft';

  if v_product_id is null then
    raise exception 'Offer must belong to an active Nigerian Jumia offer on a draft product.';
  end if;

  if p_match_status in ('matched', 'rejected') then
    if p_resolved_url is null
       or p_resolved_url !~* '^https://www\.jumia\.com\.ng/[^[:space:]]+\.html([?#].*)?$' then
      raise exception 'A resolved Jumia Nigeria product URL is required.';
    end if;

    v_resolved_match := regexp_match(
      split_part(split_part(p_resolved_url, '?', 1), '#', 1),
      '-((mpg|[a-z]{2,5})[a-z0-9]{5,})\.html$',
      'i'
    );
    if v_resolved_match is null then
      raise exception 'Resolved URL has no recognized Jumia product identifier.';
    end if;

    if p_match_status = 'matched'
       and lower(v_candidate_match[1]) <> lower(v_resolved_match[1]) then
      raise exception 'Cannot record a match when the product identifiers differ.';
    end if;
    if p_match_status = 'rejected'
       and lower(v_candidate_match[1]) = lower(v_resolved_match[1]) then
      raise exception 'Cannot record a mismatch when the product identifiers are equal.';
    end if;
  end if;

  if p_match_status = 'matched' then
    update public.products
      set sku = p_sku,
          reference_url = p_candidate_url,
          updated_by = v_user_id,
          updated_at = now()
    where id = v_product_id;

    update public.product_offers
      set affiliate_url = p_affiliate_url,
          link_validation_status = 'unchecked',
          link_validated_at = null,
          link_validation_final_url = p_resolved_url,
          link_validation_error = 'Product destination matched; affiliate tracking remains unverified.',
          product_match_status = 'matched',
          product_match_verified_at = now(),
          product_match_product_id = lower(v_candidate_match[1]),
          affiliate_link_submitted_at = now(),
          affiliate_link_submitted_by = v_user_id,
          updated_at = now()
    where id = p_offer_id;
  end if;

  insert into public.manual_affiliate_link_intakes (
    product_offer_id,
    product_id,
    candidate_product_url,
    source_sku,
    affiliate_url,
    resolved_destination_url,
    candidate_product_id,
    resolved_product_id,
    match_status,
    reason,
    submitted_by,
    verified_at
  ) values (
    p_offer_id,
    v_product_id,
    p_candidate_url,
    p_sku,
    p_affiliate_url,
    p_resolved_url,
    lower(v_candidate_match[1]),
    case when v_resolved_match is null then null else lower(v_resolved_match[1]) end,
    p_match_status,
    coalesce(nullif(left(trim(p_reason), 500), ''), 'No additional details supplied.'),
    v_user_id,
    case when p_match_status = 'matched' then now() else null end
  )
  returning id into v_intake_id;

  return v_intake_id;
end;
$$;

revoke all on function public.record_jumia_manual_link_intake(
  uuid, text, text, text, text, text, text
) from public, anon;
grant execute on function public.record_jumia_manual_link_intake(
  uuid, text, text, text, text, text, text
) to authenticated;

commit;
