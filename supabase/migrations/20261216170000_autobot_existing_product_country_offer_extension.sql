create or replace function public.extend_autobot_staged_country_offer(
  p_staging_id uuid,
  p_product_id uuid,
  p_payload jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_stage public.autobot_candidate_staging%rowtype;
  v_product public.products%rowtype;
  v_connector public.autobot_connectors%rowtype;
  v_program public.affiliate_programs%rowtype;
  v_account public.affiliate_accounts%rowtype;
  v_country public.countries%rowtype;
  v_offer public.product_offers%rowtype;
  v_terms public.affiliate_program_terms%rowtype;
  v_offer_json jsonb;
  v_source jsonb;
  v_country_evidence jsonb;
  v_description_evidence jsonb;
  v_translation jsonb;
  v_price_history jsonb;
  v_locale text;
  v_now timestamptz := now();
  v_offer_id uuid;
  v_latest_price timestamptz;
  v_price numeric;
  v_currency text;
  v_description text;
  v_error text;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'Service role is required.';
  end if;
  if p_staging_id is null or p_product_id is null
     or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'A staging ID, existing product ID and structured evidence payload are required.';
  end if;

  select * into v_stage
  from public.autobot_candidate_staging
  where id = p_staging_id
  for update;
  if not found then raise exception 'Staged candidate was not found.'; end if;

  if v_stage.stage_status = 'published' and v_stage.product_id = p_product_id then
    select id into v_offer_id
    from public.product_offers
    where product_id = p_product_id
      and affiliate_program_id = v_stage.program_id
      and country_id = (select id from public.countries where code = upper(v_stage.candidate_data ->> 'countryCode'))
    limit 1;
    return jsonb_build_object(
      'status', 'published', 'staging_id', p_staging_id,
      'product_id', p_product_id, 'offer_id', v_offer_id, 'idempotent', true
    );
  end if;
  if v_stage.stage_status <> 'processing' then
    raise exception 'Candidate must be claimed by the private worker before country-offer extension.';
  end if;
  if v_stage.validation_result ->> 'eligible' is distinct from 'true' then
    update public.autobot_candidate_staging
    set stage_status = 'held',
        failure_reason = 'Candidate has not passed the complete application validation gates.',
        processed_at = v_now, processing_started_at = null, updated_at = v_now
    where id = p_staging_id;
    return jsonb_build_object('status', 'held', 'staging_id', p_staging_id, 'reason', 'Candidate is not eligible.');
  end if;

  begin
    v_offer_json := p_payload -> 'offer';
    v_source := p_payload -> 'source_evidence';
    v_country_evidence := p_payload -> 'country_evidence';
    v_description_evidence := p_payload -> 'description_evidence';
    v_translation := p_payload -> 'translation';
    v_price_history := p_payload -> 'price_history';

    if jsonb_typeof(v_offer_json) is distinct from 'object'
      or jsonb_typeof(v_source) is distinct from 'object'
      or jsonb_typeof(v_country_evidence) is distinct from 'object'
      or jsonb_typeof(v_description_evidence) is distinct from 'object'
      or jsonb_typeof(v_translation) is distinct from 'object'
      or jsonb_typeof(v_price_history) is distinct from 'array'
      or jsonb_array_length(v_price_history) < 3
    then
      raise exception 'Country-offer payload is missing required verified evidence.';
    end if;

    select * into v_product
    from public.products
    where id = p_product_id and status = 'published'
      and source_active = true
    for update;
    if not found then
      raise exception 'Only an already-published, active catalogue product can receive another country offer.';
    end if;

    perform pg_advisory_xact_lock(hashtextextended(
      p_product_id::text || ':' || v_stage.program_id::text || ':' ||
      upper(coalesce(v_stage.candidate_data ->> 'countryCode','')), 0
    ));

    select * into v_connector
    from public.autobot_connectors
    where id = v_stage.connector_id and enabled = true
      and authorization_status = 'approved'
      and access_mode in ('api','feed')
      and affiliate_program_id = v_stage.program_id
      and affiliate_account_id = v_stage.account_id;
    if not found then raise exception 'Matching approved and enabled marketplace connector is required.'; end if;

    select * into v_program
    from public.affiliate_programs
    where id = v_stage.program_id and is_active = true;
    if not found then raise exception 'Affiliate programme is missing or inactive.'; end if;

    select * into v_account
    from public.affiliate_accounts
    where id = v_stage.account_id
      and affiliate_program_id = v_stage.program_id
      and status = 'active';
    if not found then raise exception 'Affiliate account is missing or inactive.'; end if;

    if lower(v_connector.network) <> lower(v_stage.provider_name)
      or lower(v_program.network) <> lower(v_stage.provider_name) then
      raise exception 'Connector, programme and staged provider do not match.';
    end if;

    if not exists (
      select 1 from public.product_source_evidence e
      where e.product_id = p_product_id
        and e.affiliate_program_id = v_stage.program_id
        and e.external_product_id = v_stage.external_product_id
        and e.verification_status = 'verified'
        and e.observed_at <= v_now
        and e.observed_at >= v_now - interval '30 days'
        and (e.expires_at is null or e.expires_at > v_now)
        and e.rating >= 4.0 and e.review_count >= 50
        and e.seller_positive_rating >= 85 and e.seller_months_selling >= 6
        and e.badge_check_available is not null
        and (
          (lower(v_program.network) = 'jumia' and exists (
            select 1 from jsonb_array_elements_text(e.seller_badges) b(value)
            where lower(trim(b.value)) in ('official store','verified seller')
          ))
          or (lower(v_program.network) = 'aliexpress' and exists (
            select 1 from jsonb_array_elements_text(e.seller_badges) b(value)
            where lower(trim(b.value)) in ('top brand','choice')
          ))
          or (lower(v_program.network) not in ('jumia','aliexpress')
            and ((e.badge_check_available = false) or jsonb_array_length(e.seller_badges) > 0))
        )
    ) then
      raise exception 'Existing product does not have fresh, matching verified marketplace identity and seller-quality evidence.';
    end if;

    if v_source ->> 'external_product_id' is distinct from v_stage.external_product_id
      or v_source ->> 'source_url' is distinct from v_stage.candidate_data -> 'sourceEvidence' ->> 'sourceUrl'
      or v_translation ->> 'name' is distinct from v_stage.candidate_data ->> 'title'
      or v_offer_json ->> 'affiliate_url' is distinct from v_stage.affiliate_data ->> 'url'
      or v_offer_json ->> 'country_code' is distinct from v_stage.candidate_data ->> 'countryCode'
    then
      raise exception 'Country-offer evidence does not match the staged marketplace identity, product title or validated affiliate URL.';
    end if;

    select * into v_country
    from public.countries
    where code = upper(v_offer_json ->> 'country_code') and is_active = true;
    if not found then raise exception 'Destination country is not active.'; end if;

    if upper(v_offer_json ->> 'currency_code') <> v_country.currency_code
      or v_offer_json ->> 'availability' <> 'in_stock'
      or (v_offer_json ->> 'price')::numeric <= 0
      or (v_offer_json ->> 'link_validation_http_status')::integer not between 200 and 399
      or v_offer_json ->> 'link_validation_status' <> 'valid'
      or v_offer_json ->> 'affiliate_url' !~* '^https://'
      or (v_offer_json ->> 'link_validated_at')::timestamptz > v_now
      or (v_offer_json ->> 'link_validated_at')::timestamptz < v_now - interval '24 hours'
    then
      raise exception 'Offer price, currency, stock or affiliate-link validation is invalid or stale.';
    end if;

    select * into v_terms
    from public.affiliate_program_terms
    where affiliate_program_id = v_program.id
      and verification_status = 'verified'
      and source_url ~* '^https://'
      and reviewed_at <= v_now
      and reviewed_at >= v_now - interval '90 days'
      and (expires_at is null or expires_at > v_now)
      and coalesce(terms_data -> 'serviceable_country_codes','[]'::jsonb) ? upper(v_country.code)
    order by reviewed_at desc limit 1;
    if not found then raise exception 'Current verified affiliate terms do not authorise this destination country.'; end if;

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
    if v_translation ->> 'locale' is distinct from v_locale
      or v_description_evidence ->> 'verification_status' <> 'verified'
      or v_description_evidence ->> 'description_hash' is distinct from md5(v_translation ->> 'description')
      or v_description_evidence ->> 'source_url' !~* '^https://'
      or nullif(v_description_evidence ->> 'source_name','') is null
      or (v_description_evidence ->> 'observed_at')::timestamptz > v_now
      or (v_description_evidence ->> 'observed_at')::timestamptz < v_now - interval '90 days'
      or (v_description_evidence ->> 'verified_at')::timestamptz < (v_description_evidence ->> 'observed_at')::timestamptz
      or (v_description_evidence ->> 'verified_at')::timestamptz > v_now
      or (nullif(v_description_evidence ->> 'expires_at','') is not null and (v_description_evidence ->> 'expires_at')::timestamptz <= v_now)
    then
      raise exception 'Fresh destination-locale description evidence is required.';
    end if;
    v_description := nullif(trim(v_translation ->> 'description'),'');
    if v_description is null then raise exception 'Destination-locale product description cannot be empty.'; end if;

    if not exists (
      select 1 from public.product_images i
      join public.product_image_evidence ie on ie.product_image_id = i.id
      where i.product_id = p_product_id and i.is_active = true
        and ie.verification_status = 'verified'
        and ie.authorization_status = 'authorized'
        and ie.relevance_status = 'relevant'
        and ie.image_valid = true
        and ie.observed_at <= v_now
        and ie.observed_at >= v_now - interval '90 days'
        and (ie.expires_at is null or ie.expires_at > v_now)
    ) then
      raise exception 'Existing product has no currently authorised, relevant and valid image.';
    end if;

    if v_country_evidence ->> 'verification_status' <> 'verified'
      or v_country_evidence ->> 'in_stock' <> 'true'
      or v_country_evidence ->> 'delivery_available' <> 'true'
      or v_country_evidence ->> 'tax_status' not in ('confirmed','not_applicable')
      or v_country_evidence ->> 'import_status' not in ('confirmed','not_applicable')
      or v_country_evidence ->> 'source_url' !~* '^https://'
      or nullif(v_country_evidence ->> 'source_name','') is null
      or (v_country_evidence ->> 'observed_at')::timestamptz > v_now
      or (v_country_evidence ->> 'observed_at')::timestamptz < v_now - interval '24 hours'
      or (v_country_evidence ->> 'verified_at')::timestamptz < (v_country_evidence ->> 'observed_at')::timestamptz
      or (v_country_evidence ->> 'verified_at')::timestamptz > v_now
      or (nullif(v_country_evidence ->> 'expires_at','') is not null and (v_country_evidence ->> 'expires_at')::timestamptz <= v_now)
    then
      raise exception 'Fresh destination-country stock, delivery, tax and import evidence is required.';
    end if;

    v_price := (v_offer_json ->> 'price')::numeric;
    v_currency := upper(v_offer_json ->> 'currency_code');
    select max((x ->> 'observed_at')::timestamptz)
    into v_latest_price
    from jsonb_array_elements(v_price_history) x;
    if not exists (
      select 1 from jsonb_array_elements(v_price_history) x
      where (x ->> 'observed_at')::timestamptz = v_latest_price
        and (x ->> 'price')::numeric = v_price
        and upper(x ->> 'currency_code') = v_currency
        and x ->> 'verification_status' = 'verified'
        and x ->> 'evidence_url' ~* '^https://'
        and (x ->> 'observed_at')::timestamptz >= v_now - interval '6 hours'
        and (x ->> 'observed_at')::timestamptz <= v_now
        and (x ->> 'verified_at')::timestamptz >= (x ->> 'observed_at')::timestamptz
        and (x ->> 'verified_at')::timestamptz <= v_now
        and (nullif(x ->> 'expires_at','') is null or (x ->> 'expires_at')::timestamptz > v_now)
    ) then
      raise exception 'Newest verified price observation must match the current offer price and be less than six hours old.';
    end if;
    if (
      select count(*) from jsonb_array_elements(v_price_history) x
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
      select 1 from jsonb_array_elements(v_price_history) x
      where (x ->> 'observed_at')::timestamptz > v_now
        or (x ->> 'price')::numeric <= 0
        or upper(x ->> 'currency_code') <> v_currency
        or x ->> 'verification_status' <> 'verified'
        or x ->> 'evidence_url' !~* '^https://'
    ) then
      raise exception 'Price history contains invalid or mismatched observations.';
    end if;

    if lower(v_program.network) = 'jumia'
      and (
        v_offer_json ->> 'product_match_status' <> 'matched'
        or (v_offer_json ->> 'product_match_verified_at')::timestamptz > v_now
        or (v_offer_json ->> 'product_match_verified_at')::timestamptz < v_now - interval '30 days'
        or nullif(v_offer_json ->> 'product_match_product_id','') is null
      ) then
      raise exception 'Jumia marketplace product identity match evidence is required.';
    end if;

    select * into v_offer
    from public.product_offers
    where product_id = p_product_id
      and country_id = v_country.id
      and affiliate_program_id = v_program.id
    for update;
    if found then
      raise exception 'A country offer already exists for this product and affiliate programme; use the dedicated offer-refresh workflow instead of creating a duplicate.';
    end if;

    insert into public.product_translations (
      product_id, locale, name, short_description, description, features, created_at, updated_at
    ) values (
      p_product_id, v_locale, trim(v_translation ->> 'name'),
      nullif(trim(v_translation ->> 'short_description'),''),
      v_description, coalesce(v_translation -> 'features','[]'::jsonb), v_now, v_now
    )
    on conflict (product_id, locale) do nothing;

    if not exists (
      select 1 from public.product_translations
      where product_id = p_product_id and locale = v_locale
        and description = v_description
    ) then
      raise exception 'An existing translation for this locale differs from the independently verified description; manual review is required.';
    end if;

    insert into public.product_description_evidence (
      product_id, locale, source_name, source_url, source_record_id,
      verified_claims, description_hash, verification_status,
      observed_at, verified_at, expires_at
    ) values (
      p_product_id, v_locale, v_description_evidence ->> 'source_name',
      v_description_evidence ->> 'source_url',
      nullif(v_description_evidence ->> 'source_record_id',''),
      coalesce(v_description_evidence -> 'verified_claims','[]'::jsonb),
      md5(v_description), 'verified',
      (v_description_evidence ->> 'observed_at')::timestamptz,
      (v_description_evidence ->> 'verified_at')::timestamptz,
      nullif(v_description_evidence ->> 'expires_at','')::timestamptz
    );

    insert into public.product_offers (
      product_id, country_id, affiliate_program_id, affiliate_account_id,
      external_offer_id, affiliate_url, link_validation_status, link_validated_at,
      link_validation_http_status, link_validation_final_url, price, list_price,
      currency_code, availability, is_active, product_match_status,
      product_match_verified_at, product_match_product_id, created_at, updated_at
    ) values (
      p_product_id, v_country.id, v_program.id, v_account.id,
      nullif(v_offer_json ->> 'external_offer_id',''),
      v_offer_json ->> 'affiliate_url', 'valid',
      (v_offer_json ->> 'link_validated_at')::timestamptz,
      (v_offer_json ->> 'link_validation_http_status')::smallint,
      nullif(v_offer_json ->> 'link_validation_final_url',''),
      v_price, nullif(v_offer_json ->> 'list_price','')::numeric,
      v_currency, 'in_stock', true,
      coalesce(nullif(v_offer_json ->> 'product_match_status',''),'unverified'),
      nullif(v_offer_json ->> 'product_match_verified_at','')::timestamptz,
      nullif(v_offer_json ->> 'product_match_product_id',''),
      v_now, v_now
    ) returning id into v_offer_id;

    insert into public.offer_country_evidence (
      product_offer_id, country_id, in_stock, delivery_available,
      delivery_information, tax_status, tax_information, import_status,
      import_information, restrictions, source_name, source_url, source_record_id,
      verification_status, observed_at, verified_at, expires_at
    ) values (
      v_offer_id, v_country.id, true, true,
      coalesce(v_country_evidence -> 'delivery_information','{}'::jsonb),
      v_country_evidence ->> 'tax_status',
      coalesce(v_country_evidence -> 'tax_information','{}'::jsonb),
      v_country_evidence ->> 'import_status',
      coalesce(v_country_evidence -> 'import_information','{}'::jsonb),
      coalesce(v_country_evidence -> 'restrictions','[]'::jsonb),
      v_country_evidence ->> 'source_name', v_country_evidence ->> 'source_url',
      nullif(v_country_evidence ->> 'source_record_id',''),
      'verified', (v_country_evidence ->> 'observed_at')::timestamptz,
      (v_country_evidence ->> 'verified_at')::timestamptz,
      nullif(v_country_evidence ->> 'expires_at','')::timestamptz
    );

    insert into public.price_history (
      product_offer_id, price, currency_code, observed_at, verification_status,
      evidence_url, verified_at, expires_at
    )
    select v_offer_id, (x ->> 'price')::numeric, upper(x ->> 'currency_code'),
      (x ->> 'observed_at')::timestamptz, 'verified',
      x ->> 'evidence_url', (x ->> 'verified_at')::timestamptz,
      nullif(x ->> 'expires_at','')::timestamptz
    from jsonb_array_elements(v_price_history) x
    order by (x ->> 'observed_at')::timestamptz;

    insert into public.publishing_logs (product_id, action, actor_id, details)
    values (
      p_product_id, 'published', null,
      jsonb_build_object(
        'staging_id', p_staging_id,
        'country_code', v_country.code,
        'offer_id', v_offer_id,
        'workflow', 'service_role_existing_product_country_offer_extension'
      )
    );

    update public.autobot_candidate_staging
    set stage_status = 'published', product_id = p_product_id,
      failure_reason = null, processed_at = v_now,
      processing_started_at = null, updated_at = v_now
    where id = p_staging_id;

    return jsonb_build_object(
      'status', 'published', 'staging_id', p_staging_id,
      'product_id', p_product_id, 'offer_id', v_offer_id,
      'country_code', v_country.code, 'product_created', false
    );
  exception when others then
    get stacked diagnostics v_error = message_text;
    update public.autobot_candidate_staging
    set stage_status = 'held',
      failure_reason = left(coalesce(v_error,'Country offer extension failed.'),2000),
      processed_at = v_now, processing_started_at = null, updated_at = v_now
    where id = p_staging_id;
    return jsonb_build_object(
      'status','held','staging_id',p_staging_id,
      'product_id',p_product_id,
      'reason',left(coalesce(v_error,'Country offer extension failed.'),2000)
    );
  end;
end;
$function$;

revoke all on function public.extend_autobot_staged_country_offer(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.extend_autobot_staged_country_offer(uuid, uuid, jsonb) to service_role;

comment on function public.extend_autobot_staged_country_offer(uuid, uuid, jsonb) is
  'Adds a verified destination-country offer to an existing published product without creating a duplicate product; service-role only and evidence-gated.';
