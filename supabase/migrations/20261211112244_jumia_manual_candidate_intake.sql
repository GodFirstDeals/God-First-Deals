begin;

-- Allow Jumia product URLs on the marketplace's subdomains, including mobile URLs.
alter table public.manual_affiliate_link_intakes
  drop constraint if exists manual_affiliate_link_intakes_candidate_product_url_check;
alter table public.manual_affiliate_link_intakes
  add constraint manual_affiliate_link_intakes_candidate_product_url_check
  check (candidate_product_url ~* '^https://([a-z0-9-]+\\.)*jumia\\.com\\.ng/');

-- Create a new Jumia draft from a URL and SKU supplied manually by an administrator.
-- No marketplace login, crawling, or catalogue extraction is performed.
create or replace function public.create_jumia_manual_candidate(
  p_name text,
  p_sku text,
  p_candidate_url text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_sku text := upper(trim(coalesce(p_sku, '')));
  v_url text := trim(coalesce(p_candidate_url, ''));
  v_product_match text[];
  v_product_id uuid := gen_random_uuid();
  v_offer_id uuid;
  v_program_id uuid;
  v_country_id uuid;
  v_currency text;
  v_locale text;
begin
  if v_user_id is null or not public.is_admin() then
    raise exception 'Administrator access is required.';
  end if;

  if char_length(v_name) < 3 or char_length(v_name) > 200 then
    raise exception 'Enter a product name between 3 and 200 characters.';
  end if;
  if v_sku !~ '^[A-Z0-9][A-Z0-9_-]{4,63}$' then
    raise exception 'Enter a valid Jumia SKU.';
  end if;
  if char_length(v_url) > 2048
     or v_url !~* '^https://([a-z0-9-]+\\.)*jumia\\.com\\.ng/[^[:space:]]+\\.html([?#].*)?$' then
    raise exception 'Enter an HTTPS Jumia Nigeria product page URL.';
  end if;

  v_product_match := regexp_match(
    split_part(split_part(v_url, '?', 1), '#', 1),
    '-((mpg|[a-z]{2,5})[a-z0-9]{5,}|[0-9]{6,})\\.html$',
    'i'
  );
  if v_product_match is null then
    raise exception 'The product URL does not contain a recognized Jumia product ID.';
  end if;

  if exists (select 1 from public.products p where upper(p.sku) = v_sku) then
    raise exception 'That SKU is already in the catalogue.';
  end if;
  if exists (
    select 1 from public.products p
    where p.reference_url is not null
      and lower(p.reference_url) like '%' || lower(v_product_match[1]) || '.html%'
  ) then
    raise exception 'That Jumia product ID is already in the catalogue.';
  end if;

  select ap.id into v_program_id
  from public.affiliate_programs ap
  where lower(ap.network) = 'jumia'
  order by ap.is_active desc, ap.created_at asc
  limit 1;

  select c.id, c.currency_code, c.default_locale
    into v_country_id, v_currency, v_locale
  from public.countries c
  where c.code = 'NG' and c.is_active = true
  limit 1;

  if v_program_id is null or v_country_id is null then
    raise exception 'The Nigerian Jumia programme or country configuration is missing.';
  end if;

  insert into public.products (
    id, slug, sku, status, source_active, reference_url, created_by, updated_by
  ) values (
    v_product_id,
    'jumia-' || lower(v_product_match[1]),
    v_sku,
    'draft',
    false,
    v_url,
    v_user_id,
    v_user_id
  );

  insert into public.product_translations (product_id, locale, name)
  values (v_product_id, coalesce(v_locale, 'en-NG'), v_name);

  insert into public.product_offers (
    product_id, country_id, affiliate_program_id, currency_code, availability, is_active
  ) values (
    v_product_id, v_country_id, v_program_id, coalesce(v_currency, 'NGN'), 'unknown', true
  )
  returning id into v_offer_id;

  return jsonb_build_object(
    'product_id', v_product_id,
    'offer_id', v_offer_id,
    'product_id_from_url', lower(v_product_match[1]),
    'status', 'draft'
  );
end;
$$;

revoke all on function public.create_jumia_manual_candidate(text, text, text) from public, anon;
grant execute on function public.create_jumia_manual_candidate(text, text, text) to authenticated;

-- Keep the existing audited link-intake function compatible with numeric Jumia IDs
-- and Jumia subdomains. Link destination matching remains exact by product ID.
create or replace function public.record_jumia_manual_link_intake(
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

  if p_candidate_url is null or char_length(p_candidate_url) > 2048
     or p_candidate_url !~* '^https://([a-z0-9-]+\\.)*jumia\\.com\\.ng/[^[:space:]]+\\.html([?#].*)?$' then
    raise exception 'Candidate must be an HTTPS Jumia Nigeria product URL.';
  end if;

  if p_affiliate_url is null or char_length(p_affiliate_url) > 2048
     or p_affiliate_url !~* '^https://(jmia\\.io|jforce\\.jumia\\.com\\.ng)/[^[:space:]]+' then
    raise exception 'Affiliate URL must use an approved HTTPS JForce host.';
  end if;

  if p_sku is null or p_sku !~ '^[A-Z0-9][A-Z0-9_-]{4,63}$' then
    raise exception 'A valid Jumia SKU is required.';
  end if;

  v_candidate_match := regexp_match(
    split_part(split_part(p_candidate_url, '?', 1), '#', 1),
    '-((mpg|[a-z]{2,5})[a-z0-9]{5,}|[0-9]{6,})\\.html$',
    'i'
  );
  if v_candidate_match is null then
    raise exception 'Candidate URL has no recognized Jumia product identifier.';
  end if;

  select po.product_id into v_product_id
  from public.product_offers po
  join public.countries c on c.id = po.country_id
  join public.affiliate_programs ap on ap.id = po.affiliate_program_id
  join public.products p on p.id = po.product_id
  where po.id = p_offer_id
    and c.code = 'NG'
    and lower(ap.network) = 'jumia'
    and p.status = 'draft';

  if v_product_id is null then
    raise exception 'Offer must belong to a Nigerian Jumia offer on a draft product.';
  end if;

  if p_match_status in ('matched', 'rejected') then
    if p_resolved_url is null or char_length(p_resolved_url) > 2048
       or p_resolved_url !~* '^https://www\\.jumia\\.com\\.ng/[^[:space:]]+\\.html([?#].*)?$' then
      raise exception 'A resolved Jumia Nigeria product URL is required.';
    end if;

    v_resolved_match := regexp_match(
      split_part(split_part(p_resolved_url, '?', 1), '#', 1),
      '-((mpg|[a-z]{2,5})[a-z0-9]{5,}|[0-9]{6,})\\.html$',
      'i'
    );
    if v_resolved_match is null then
      raise exception 'Resolved URL has no recognized Jumia product identifier.';
    end if;

    if p_match_status = 'matched' and lower(v_candidate_match[1]) <> lower(v_resolved_match[1]) then
      raise exception 'Cannot record a match when the product identifiers differ.';
    end if;
    if p_match_status = 'rejected' and lower(v_candidate_match[1]) = lower(v_resolved_match[1]) then
      raise exception 'Cannot record a mismatch when the product identifiers are equal.';
    end if;
  end if;

  if p_match_status = 'matched' then
    update public.products
      set sku = upper(trim(p_sku)),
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
    product_offer_id, product_id, candidate_product_url, source_sku, affiliate_url,
    resolved_destination_url, candidate_product_id, resolved_product_id,
    match_status, reason, submitted_by, verified_at
  ) values (
    p_offer_id, v_product_id, p_candidate_url, upper(trim(p_sku)), p_affiliate_url,
    p_resolved_url, lower(v_candidate_match[1]),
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

revoke all on function public.record_jumia_manual_link_intake(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.record_jumia_manual_link_intake(uuid, text, text, text, text, text, text) to authenticated;

commit;
