CREATE OR REPLACE FUNCTION public.import_autobot_staged_candidate(p_staging_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_stage public.autobot_candidate_staging%rowtype;
  v_connector public.autobot_connectors%rowtype;
  v_program public.affiliate_programs%rowtype;
  v_account public.affiliate_accounts%rowtype;
  v_country public.countries%rowtype;
  v_terms public.affiliate_program_terms%rowtype;
  v_product_id uuid;
  v_offer_id uuid;
  v_image_id uuid;
  v_image jsonb;
  v_now timestamptz := now();
  v_error text;
  v_slug text;
  v_locale text;
  v_description text;
  v_price numeric;
  v_currency text;
  v_latest_price timestamptz;
  v_price_count integer;
  v_source jsonb;
  v_offer jsonb;
  v_translation jsonb;
  v_country_evidence jsonb;
  v_description_evidence jsonb;
  v_product jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'Service role is required.';
  end if;

  if p_staging_id is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'A staging ID and structured catalogue payload are required.';
  end if;

  select * into v_stage
  from public.autobot_candidate_staging
  where id = p_staging_id
  for update;

  if not found then
    raise exception 'Staged candidate was not found.';
  end if;

  if v_stage.stage_status = 'published' and v_stage.product_id is not null then
    return jsonb_build_object('status', 'published', 'staging_id', p_staging_id, 'product_id', v_stage.product_id, 'idempotent', true);
  end if;

  if v_stage.stage_status <> 'processing' then
    raise exception 'Candidate must be claimed by the private worker before import.';
  end if;

  if v_stage.validation_result ->> 'eligible' is distinct from 'true' then
    update public.autobot_candidate_staging
    set stage_status = 'held',
        failure_reason = 'Candidate has not passed the complete application validation gates.',
        processed_at = v_now,
        processing_started_at = null,
        updated_at = v_now
    where id = p_staging_id;
    return jsonb_build_object('status', 'held', 'staging_id', p_staging_id, 'reason', 'Candidate is not eligible.');
  end if;

  begin
    v_product := p_payload -> 'product';
    v_translation := p_payload -> 'translation';
    v_offer := p_payload -> 'offer';
    v_source := p_payload -> 'source_evidence';
    v_country_evidence := p_payload -> 'country_evidence';
    v_description_evidence := p_payload -> 'description_evidence';

    if jsonb_typeof(v_product) is distinct from 'object'
      or jsonb_typeof(v_translation) is distinct from 'object'
      or jsonb_typeof(v_offer) is distinct from 'object'
      or jsonb_typeof(v_source) is distinct from 'object'
      or jsonb_typeof(v_country_evidence) is distinct from 'object'
      or jsonb_typeof(v_description_evidence) is distinct from 'object'
      or jsonb_typeof(p_payload -> 'images') is distinct from 'array'
      or jsonb_typeof(p_payload -> 'price_history') is distinct from 'array'
    then
      raise exception 'Catalogue payload is missing one or more required evidence objects or arrays.';
    end if;

    select * into v_connector
    from public.autobot_connectors
    where id = v_stage.connector_id
      and enabled = true
      and authorization_status = 'approved'
      and access_mode in ('api', 'feed')
      and affiliate_program_id = v_stage.program_id
      and affiliate_account_id = v_stage.account_id;
    if not found then
      raise exception 'The staged candidate has no matching approved and enabled marketplace connector.';
    end if;

    select * into v_program
    from public.affiliate_programs
    where id = v_stage.program_id and is_active = true;
    if not found then
      raise exception 'Affiliate programme is missing or inactive.';
    end if;

    select * into v_account
    from public.affiliate_accounts
    where id = v_stage.account_id
      and affiliate_program_id = v_stage.program_id
      and status = 'active';
    if not found then
      raise exception 'Affiliate account is missing or inactive.';
    end if;

    if lower(v_connector.network) <> lower(v_stage.provider_name)
      or lower(v_program.network) <> lower(v_stage.provider_name)
    then
      raise exception 'Connector, programme and staged provider do not match.';
    end if;

    if exists (
      select 1 from public.product_source_evidence e
      where e.affiliate_program_id = v_stage.program_id
        and e.external_product_id = v_stage.external_product_id
    ) then
      raise exception 'This marketplace product already exists. A separate country-offer extension workflow is required; duplicate product creation was blocked.';
    end if;

    if nullif(trim(v_product ->> 'slug'), '') is null
      or v_product ->> 'slug' !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      or nullif(trim(v_translation ->> 'name'), '') is null
      or nullif(trim(v_translation ->> 'description'), '') is null
      or nullif(trim(v_product ->> 'reference_url'), '') is null
      or v_product ->> 'reference_url' !~* '^https://'
    then
      raise exception 'Product slug, name, source URL and non-empty description are required.';
    end if;

    if v_translation ->> 'name' is distinct from v_stage.candidate_data ->> 'title'
      or v_product ->> 'reference_url' is distinct from v_stage.candidate_data ->> 'productUrl'
      or v_offer ->> 'affiliate_url' is distinct from v_stage.affiliate_data ->> 'url'
      or v_offer ->> 'country_code' is distinct from v_stage.candidate_data ->> 'countryCode'
      or v_source ->> 'external_product_id' is distinct from v_stage.external_product_id
      or v_source ->> 'source_url' is distinct from v_stage.candidate_data -> 'sourceEvidence' ->> 'sourceUrl'
    then
      raise exception 'Catalogue payload does not match the original staged marketplace candidate or validated affiliate link.';
    end if;

    select * into v_country
    from public.countries
    where code = upper(v_offer ->> 'country_code')
      and is_active = true;
    if not found then
      raise exception 'Destination country is not active.';
    end if;

    if upper(v_offer ->> 'currency_code') <> v_country.currency_code
      or v_offer ->> 'availability' <> 'in_stock'
      or (v_offer ->> 'price')::numeric <= 0
      or (v_offer ->> 'link_validation_http_status')::integer not between 200 and 399
      or nullif(v_offer ->> 'affiliate_url', '') is null
      or v_offer ->> 'affiliate_url' !~* '^https://'
      or v_offer ->> 'link_validation_status' <> 'valid'
      or nullif(v_offer ->> 'link_validated_at', '') is null
      or (v_offer ->> 'link_validated_at')::timestamptz > v_now
      or (v_offer ->> 'link_validated_at')::timestamptz < v_now - interval '24 hours'
      or (nullif(v_offer ->> 'link_validation_final_url', '') is not null
          and v_offer ->> 'link_validation_final_url' !~* '^https://')
    then
      raise exception 'Offer currency, stock, price or affiliate-link validation is invalid or stale.';
    end if;

    select * into v_terms
    from public.affiliate_program_terms
    where affiliate_program_id = v_program.id
      and verification_status = 'verified'
      and source_url ~* '^https://'
      and reviewed_at <= v_now
      and reviewed_at >= v_now - interval '90 days'
      and (expires_at is null or expires_at > v_now)
      and coalesce(terms_data -> 'serviceable_country_codes', '[]'::jsonb) ? upper(v_offer ->> 'country_code')
    order by reviewed_at desc
    limit 1;
    if not found then
      raise exception 'Current verified affiliate terms do not authorise this destination country.';
    end if;

    if not exists (
      select 1 from public.affiliate_program_service_areas sa
      where sa.affiliate_program_id = v_program.id
        and sa.country_id = v_country.id
        and sa.verification_status = 'verified'
        and sa.source_url ~* '^https://'
        and sa.verified_at <= v_now
        and sa.verified_at >= v_now - interval '90 days'
        and (sa.expires_at is null or sa.expires_at > v_now)
    ) then
      raise exception 'Current verified advertiser service-area evidence is missing for this country.';
    end if;

    v_locale := v_country.default_locale;
    if v_translation ->> 'locale' is distinct from v_locale then
      raise exception 'Translation locale must match the destination country default locale.';
    end if;
    v_description := v_translation ->> 'description';

    if v_source ->> 'verification_status' <> 'verified'
      or v_source ->> 'source_url' !~* '^https://'
      or nullif(v_source ->> 'source_name', '') is null
      or (v_source ->> 'rating')::numeric < 4.0
      or (v_source ->> 'review_count')::integer < 50
      or (v_source ->> 'seller_positive_rating')::numeric < 85
      or (v_source ->> 'seller_months_selling')::integer < 6
      or v_source ->> 'badge_check_available' not in ('true', 'false')
      or (v_source ->> 'observed_at')::timestamptz > v_now
      or (v_source ->> 'observed_at')::timestamptz < v_now - interval '30 days'
      or (v_source ->> 'verified_at')::timestamptz < (v_source ->> 'observed_at')::timestamptz
      or (v_source ->> 'verified_at')::timestamptz > v_now
      or (nullif(v_source ->> 'expires_at', '') is not null and (v_source ->> 'expires_at')::timestamptz <= v_now)
    then
      raise exception 'Verified product or seller evidence is missing, stale or below the required quality thresholds.';
    end if;

    if lower(v_program.network) = 'jumia'
      and not exists (
        select 1 from jsonb_array_elements_text(coalesce(v_source -> 'seller_badges', '[]'::jsonb)) b(value)
        where lower(trim(b.value)) in ('official store', 'verified seller')
      )
    then
      raise exception 'A verified Jumia Official Store or Verified Seller badge is required.';
    elsif lower(v_program.network) = 'aliexpress'
      and not exists (
        select 1 from jsonb_array_elements_text(coalesce(v_source -> 'seller_badges', '[]'::jsonb)) b(value)
        where lower(trim(b.value)) in ('top brand', 'choice')
      )
    then
      raise exception 'A verified AliExpress Top Brand or Choice badge is required.';
    elsif lower(v_program.network) not in ('jumia', 'aliexpress')
      and not (
        (v_source ->> 'badge_check_available' = 'false')
        or (v_source ->> 'badge_check_available' = 'true'
            and jsonb_array_length(coalesce(v_source -> 'seller_badges', '[]'::jsonb)) > 0)
      )
    then
      raise exception 'Seller badge availability must be explicitly checked and documented.';
    end if;

    if lower(v_program.network) = 'jumia'
      and (
        v_offer ->> 'product_match_status' <> 'matched'
        or nullif(v_offer ->> 'product_match_verified_at', '') is null
        or (v_offer ->> 'product_match_verified_at')::timestamptz > v_now
        or (v_offer ->> 'product_match_verified_at')::timestamptz < v_now - interval '30 days'
        or nullif(v_offer ->> 'product_match_product_id', '') is null
      )
    then
      raise exception 'Jumia marketplace product identity match evidence is required.';
    end if;

    if v_country_evidence ->> 'verification_status' <> 'verified'
      or v_country_evidence ->> 'source_url' !~* '^https://'
      or nullif(v_country_evidence ->> 'source_name', '') is null
      or v_country_evidence ->> 'in_stock' <> 'true'
      or v_country_evidence ->> 'delivery_available' <> 'true'
      or v_country_evidence ->> 'tax_status' not in ('confirmed', 'not_applicable')
      or v_country_evidence ->> 'import_status' not in ('confirmed', 'not_applicable')
      or (v_country_evidence ->> 'observed_at')::timestamptz > v_now
      or (v_country_evidence ->> 'observed_at')::timestamptz < v_now - interval '24 hours'
      or (v_country_evidence ->> 'verified_at')::timestamptz < (v_country_evidence ->> 'observed_at')::timestamptz
      or (v_country_evidence ->> 'verified_at')::timestamptz > v_now
      or (nullif(v_country_evidence ->> 'expires_at', '') is not null and (v_country_evidence ->> 'expires_at')::timestamptz <= v_now)
    then
      raise exception 'Fresh destination-country stock, delivery, tax and import evidence is required.';
    end if;

    if v_description_evidence ->> 'verification_status' <> 'verified'
      or v_description_evidence ->> 'source_url' !~* '^https://'
      or nullif(v_description_evidence ->> 'source_name', '') is null
      or v_description_evidence ->> 'description_hash' is distinct from md5(v_description)
      or (v_description_evidence ->> 'observed_at')::timestamptz > v_now
      or (v_description_evidence ->> 'observed_at')::timestamptz < v_now - interval '90 days'
      or (v_description_evidence ->> 'verified_at')::timestamptz < (v_description_evidence ->> 'observed_at')::timestamptz
      or (v_description_evidence ->> 'verified_at')::timestamptz > v_now
      or (nullif(v_description_evidence ->> 'expires_at', '') is not null and (v_description_evidence ->> 'expires_at')::timestamptz <= v_now)
    then
      raise exception 'Description evidence is not current or does not match the destination-locale description.';
    end if;

    if jsonb_array_length(p_payload -> 'images') < 1 then
      raise exception 'At least one authorised product image is required.';
    end if;

    if jsonb_array_length(p_payload -> 'price_history') < 3 then
      raise exception 'At least three verified price observations are required to check discount history.';
    end if;

    v_price := (v_offer ->> 'price')::numeric;
    v_currency := upper(v_offer ->> 'currency_code');

    select max((x ->> 'observed_at')::timestamptz), count(*)
    into v_latest_price, v_price_count
    from jsonb_array_elements(p_payload -> 'price_history') x;

    if v_price_count < 3 then
      raise exception 'Insufficient price observations.';
    end if;

    if not exists (
      select 1
      from jsonb_array_elements(p_payload -> 'price_history') x
      where (x ->> 'observed_at')::timestamptz = v_latest_price
        and (x ->> 'price')::numeric = v_price
        and upper(x ->> 'currency_code') = v_currency
        and x ->> 'verification_status' = 'verified'
        and x ->> 'evidence_url' ~* '^https://'
        and (x ->> 'observed_at')::timestamptz >= v_now - interval '6 hours'
        and (x ->> 'observed_at')::timestamptz <= v_now
        and (x ->> 'verified_at')::timestamptz >= (x ->> 'observed_at')::timestamptz
        and (x ->> 'verified_at')::timestamptz <= v_now
        and (nullif(x ->> 'expires_at', '') is null or (x ->> 'expires_at')::timestamptz > v_now)
    ) then
      raise exception 'The newest price observation does not verify the current offer price.';
    end if;

    if (
      select count(*) from jsonb_array_elements(p_payload -> 'price_history') x
      where (x ->> 'observed_at')::timestamptz < v_latest_price
        and (x ->> 'price')::numeric > 0
        and upper(x ->> 'currency_code') = v_currency
        and x ->> 'verification_status' = 'verified'
        and x ->> 'evidence_url' ~* '^https://'
        and (x ->> 'verified_at')::timestamptz >= (x ->> 'observed_at')::timestamptz
        and (x ->> 'verified_at')::timestamptz <= v_now
    ) < 2 then
      raise exception 'Two earlier verified comparable prices are required.';
    end if;

    if exists (
      select 1 from jsonb_array_elements(p_payload -> 'price_history') x
      where (x ->> 'observed_at')::timestamptz > v_now
        or (x ->> 'price')::numeric <= 0
        or upper(x ->> 'currency_code') <> v_currency
        or x ->> 'verification_status' <> 'verified'
        or x ->> 'evidence_url' !~* '^https://'
    ) then
      raise exception 'Price history contains invalid, unverified or mismatched observations.';
    end if;

    if exists (
      select 1 from jsonb_array_elements(p_payload -> 'images') x
      where x ->> 'image_url' !~* '^https://'
        or x ->> 'verification_status' <> 'verified'
        or x ->> 'authorization_status' <> 'authorized'
        or x ->> 'relevance_status' <> 'relevant'
        or x ->> 'image_valid' <> 'true'
        or nullif(x ->> 'attribution_text', '') is null
        or nullif(x ->> 'source_name', '') is null
        or x ->> 'source_url' !~* '^https://'
        or (x ->> 'observed_at')::timestamptz > v_now
        or (x ->> 'observed_at')::timestamptz < v_now - interval '90 days'
        or (x ->> 'verified_at')::timestamptz < (x ->> 'observed_at')::timestamptz
        or (x ->> 'verified_at')::timestamptz > v_now
        or (nullif(x ->> 'expires_at', '') is not null and (x ->> 'expires_at')::timestamptz <= v_now)
    ) then
      raise exception 'One or more product images lack current authorisation, relevance, validity or attribution evidence.';
    end if;

    if exists (
      select 1 from jsonb_array_elements(p_payload -> 'images') x
      where not exists (
        select 1 from jsonb_array_elements(coalesce(v_stage.candidate_data -> 'images', '[]'::jsonb)) original
        where original ->> 'url' = x ->> 'image_url'
      )
    ) then
      raise exception 'Image URL does not match the original marketplace candidate.';
    end if;

    if (v_source ->> 'rating')::numeric is distinct from (v_stage.candidate_data -> 'seller' ->> 'rating')::numeric
      or (v_source ->> 'review_count')::integer is distinct from (v_stage.candidate_data -> 'seller' ->> 'reviewCount')::integer
      or (v_source ->> 'seller_positive_rating')::numeric is distinct from (v_stage.candidate_data -> 'seller' ->> 'positiveRating')::numeric
      or (v_source ->> 'seller_months_selling')::integer is distinct from (v_stage.candidate_data -> 'seller' ->> 'monthsSelling')::integer
      or v_price is distinct from (v_stage.candidate_data -> 'price' ->> 'amount')::numeric
      or v_currency is distinct from upper(v_stage.candidate_data -> 'price' ->> 'currency')
    then
      raise exception 'Verified seller or price values do not match the original staged source record.';
    end if;

    insert into public.products (
      slug, sku, brand, status, source_active, reference_url, created_at, updated_at
    ) values (
      lower(trim(v_product ->> 'slug')),
      nullif(trim(v_product ->> 'sku'), ''),
      nullif(trim(v_product ->> 'brand'), ''),
      'draft',
      true,
      v_product ->> 'reference_url',
      v_now,
      v_now
    ) returning id into v_product_id;

    insert into public.product_translations (
      product_id, locale, name, short_description, description, features, created_at, updated_at
    ) values (
      v_product_id,
      v_locale,
      trim(v_translation ->> 'name'),
      nullif(trim(v_translation ->> 'short_description'), ''),
      v_description,
      coalesce(v_translation -> 'features', '[]'::jsonb),
      v_now,
      v_now
    );

    insert into public.product_source_evidence (
      product_id, affiliate_program_id, external_product_id, rating, review_count,
      seller_positive_rating, seller_months_selling, seller_badges, badge_check_available,
      source_name, source_url, source_record_id, verification_status, observed_at, verified_at, expires_at
    ) values (
      v_product_id, v_stage.program_id, v_stage.external_product_id,
      (v_source ->> 'rating')::numeric, (v_source ->> 'review_count')::integer,
      (v_source ->> 'seller_positive_rating')::numeric, (v_source ->> 'seller_months_selling')::integer,
      coalesce(v_source -> 'seller_badges', '[]'::jsonb), (v_source ->> 'badge_check_available')::boolean,
      v_source ->> 'source_name', v_source ->> 'source_url', v_stage.external_product_id,
      'verified', (v_source ->> 'observed_at')::timestamptz,
      (v_source ->> 'verified_at')::timestamptz,
      nullif(v_source ->> 'expires_at', '')::timestamptz
    );

    insert into public.product_offers (
      product_id, country_id, affiliate_program_id, affiliate_account_id,
      external_offer_id, affiliate_url, link_validation_status, link_validated_at,
      link_validation_http_status, link_validation_final_url, price, list_price,
      currency_code, availability, is_active, product_match_status,
      product_match_verified_at, product_match_product_id, created_at, updated_at
    ) values (
      v_product_id, v_country.id, v_stage.program_id, v_stage.account_id,
      nullif(v_offer ->> 'external_offer_id', ''),
      v_offer ->> 'affiliate_url', 'valid',
      (v_offer ->> 'link_validated_at')::timestamptz,
      (v_offer ->> 'link_validation_http_status')::smallint,
      nullif(v_offer ->> 'link_validation_final_url', ''),
      v_price, nullif(v_offer ->> 'list_price', '')::numeric,
      v_currency, 'in_stock', true,
      coalesce(nullif(v_offer ->> 'product_match_status', ''), 'unverified'),
      nullif(v_offer ->> 'product_match_verified_at', '')::timestamptz,
      nullif(v_offer ->> 'product_match_product_id', ''),
      v_now, v_now
    ) returning id into v_offer_id;

    insert into public.offer_country_evidence (
      product_offer_id, country_id, in_stock, delivery_available,
      delivery_information, tax_status, tax_information, import_status,
      import_information, restrictions, source_name, source_url, source_record_id,
      verification_status, observed_at, verified_at, expires_at
    ) values (
      v_offer_id, v_country.id, true, true,
      coalesce(v_country_evidence -> 'delivery_information', '{}'::jsonb),
      v_country_evidence ->> 'tax_status',
      coalesce(v_country_evidence -> 'tax_information', '{}'::jsonb),
      v_country_evidence ->> 'import_status',
      coalesce(v_country_evidence -> 'import_information', '{}'::jsonb),
      coalesce(v_country_evidence -> 'restrictions', '[]'::jsonb),
      v_country_evidence ->> 'source_name', v_country_evidence ->> 'source_url',
      nullif(v_country_evidence ->> 'source_record_id', ''),
      'verified', (v_country_evidence ->> 'observed_at')::timestamptz,
      (v_country_evidence ->> 'verified_at')::timestamptz,
      nullif(v_country_evidence ->> 'expires_at', '')::timestamptz
    );

    insert into public.price_history (
      product_offer_id, price, currency_code, observed_at, verification_status,
      evidence_url, verified_at, expires_at
    )
    select
      v_offer_id,
      (x ->> 'price')::numeric,
      upper(x ->> 'currency_code'),
      (x ->> 'observed_at')::timestamptz,
      'verified',
      x ->> 'evidence_url',
      (x ->> 'verified_at')::timestamptz,
      nullif(x ->> 'expires_at', '')::timestamptz
    from jsonb_array_elements(p_payload -> 'price_history') x
    order by (x ->> 'observed_at')::timestamptz;

    for v_image in select value from jsonb_array_elements(p_payload -> 'images')
    loop
      insert into public.product_images (
        product_id, image_url, alt_text, position, is_primary, is_active, created_at, updated_at
      ) values (
        v_product_id,
        v_image ->> 'image_url',
        nullif(trim(v_image ->> 'alt_text'), ''),
        coalesce(nullif(v_image ->> 'position', '')::integer, 0),
        coalesce(nullif(v_image ->> 'position', '')::integer, 0) = 0,
        true, v_now, v_now
      ) returning id into v_image_id;

      insert into public.product_image_evidence (
        product_image_id, source_name, source_url, authorization_status,
        relevance_status, image_valid, attribution_text, verification_status,
        observed_at, verified_at, expires_at
      ) values (
        v_image_id, v_image ->> 'source_name', v_image ->> 'source_url',
        'authorized', 'relevant', true, v_image ->> 'attribution_text',
        'verified', (v_image ->> 'observed_at')::timestamptz,
        (v_image ->> 'verified_at')::timestamptz,
        nullif(v_image ->> 'expires_at', '')::timestamptz
      );
    end loop;

    insert into public.product_description_evidence (
      product_id, locale, source_name, source_url, source_record_id,
      verified_claims, description_hash, verification_status,
      observed_at, verified_at, expires_at
    ) values (
      v_product_id, v_locale, v_description_evidence ->> 'source_name',
      v_description_evidence ->> 'source_url',
      nullif(v_description_evidence ->> 'source_record_id', ''),
      coalesce(v_description_evidence -> 'verified_claims', '[]'::jsonb),
      md5(v_description), 'verified',
      (v_description_evidence ->> 'observed_at')::timestamptz,
      (v_description_evidence ->> 'verified_at')::timestamptz,
      nullif(v_description_evidence ->> 'expires_at', '')::timestamptz
    );

    update public.products
    set status = 'published',
        published_at = v_now,
        updated_at = v_now
    where id = v_product_id;

    insert into public.publishing_logs (product_id, action, actor_id, details)
    values (
      v_product_id,
      'autobot_published',
      null,
      jsonb_build_object(
        'staging_id', p_staging_id,
        'country_code', v_country.code,
        'offer_id', v_offer_id,
        'workflow', 'service_role_atomic_import_with_independent_publication_guard'
      )
    );

    update public.autobot_candidate_staging
    set stage_status = 'published',
        product_id = v_product_id,
        failure_reason = null,
        processed_at = v_now,
        processing_started_at = null,
        updated_at = v_now
    where id = p_staging_id;

    return jsonb_build_object(
      'status', 'published',
      'staging_id', p_staging_id,
      'product_id', v_product_id,
      'offer_id', v_offer_id,
      'country_code', v_country.code
    );
  exception when others then
    get stacked diagnostics v_error = message_text;
    update public.autobot_candidate_staging
    set stage_status = 'held',
        failure_reason = left(coalesce(v_error, 'Catalogue import failed.'), 2000),
        processed_at = v_now,
        processing_started_at = null,
        updated_at = v_now
    where id = p_staging_id;
    return jsonb_build_object(
      'status', 'held',
      'staging_id', p_staging_id,
      'reason', left(coalesce(v_error, 'Catalogue import failed.'), 2000)
    );
  end;
end;
$function$


revoke all on function public.import_autobot_staged_candidate(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_autobot_staged_candidate(uuid, jsonb) to service_role;
