begin;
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
  v_account_id uuid;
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
     or v_url !~* '^https://([a-z0-9-]+\.)*jumia\.com\.ng/[^[:space:]]+\.html([?#].*)?$' then
    raise exception 'Enter an HTTPS Jumia Nigeria product page URL.';
  end if;

  v_product_match := regexp_match(
    split_part(split_part(v_url, '?', 1), '#', 1),
    '-((mpg|[a-z]{2,5})[a-z0-9]{5,}|[0-9]{6,})\.html$',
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

  select aa.id into v_account_id
  from public.affiliate_accounts aa
  where aa.affiliate_program_id = v_program_id
    and aa.status = 'active'
  order by aa.created_at asc
  limit 1;

  select c.id, c.currency_code, c.default_locale
    into v_country_id, v_currency, v_locale
  from public.countries c
  where c.code = 'NG' and c.is_active = true
  limit 1;

  if v_program_id is null or v_account_id is null or v_country_id is null then
    raise exception 'The active Nigerian Jumia programme, affiliate account, or country configuration is missing.';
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
    product_id, country_id, affiliate_program_id, affiliate_account_id, currency_code, availability, is_active
  ) values (
    v_product_id, v_country_id, v_program_id, v_account_id, coalesce(v_currency, 'NGN'), 'unknown', true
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
commit;
