begin;
create or replace function public.publish_product_after_review(p_product_id uuid, p_country_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_now timestamptz := now();
  v_country public.countries%rowtype;
  v_product public.products%rowtype;
  v_offer public.product_offers%rowtype;
  v_program public.affiliate_programs%rowtype;
  v_account public.affiliate_accounts%rowtype;
  v_source public.product_source_evidence%rowtype;
  v_country_evidence public.offer_country_evidence%rowtype;
  v_translation public.product_translations%rowtype;
  v_latest_price public.price_history%rowtype;
  v_prior_count integer;
  v_reference_price numeric;
  v_claimed_discount numeric;
  v_actual_discount numeric;
  v_image_ok boolean;
  v_description_ok boolean;
begin
  if v_user_id is null or not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_country_code is null or p_country_code !~ '^[A-Z]{2}$' then raise exception 'Choose a valid two-letter destination country.'; end if;
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'Product was not found.'; end if;
  if v_product.status <> 'draft' then raise exception 'Only draft products can be published.'; end if;
  select * into v_country from public.countries where code = p_country_code and is_active = true;
  if not found then raise exception 'The selected destination country is not active.'; end if;
  select po.* into v_offer from public.product_offers po
    where po.product_id = p_product_id and po.country_id = v_country.id and po.is_active = true
    order by po.updated_at desc limit 1;
  if not found then raise exception 'No active offer exists for this product and country.'; end if;
  select * into v_program from public.affiliate_programs where id = v_offer.affiliate_program_id;
  if not found or v_program.is_active is distinct from true then raise exception 'The affiliate programme is not active.'; end if;
  if v_offer.affiliate_account_id is null then raise exception 'The affiliate account is not connected to this offer.'; end if;
  select * into v_account from public.affiliate_accounts
    where id = v_offer.affiliate_account_id and affiliate_program_id = v_offer.affiliate_program_id;
  if not found or v_account.status <> 'active' then raise exception 'The affiliate account is not active.'; end if;
  if v_offer.link_validation_status <> 'valid' or v_offer.affiliate_url is null
     or v_offer.affiliate_url !~* '^https?://' or v_offer.link_validated_at is null then
    raise exception 'The affiliate tracking link has not passed link validation.';
  end if;
  select * into v_source from public.product_source_evidence
    where product_id = p_product_id and affiliate_program_id = v_offer.affiliate_program_id
    order by observed_at desc limit 1;
  if not found or v_source.verification_status <> 'verified'
     or v_source.source_url is null or v_source.source_url !~* '^https?://'
     or v_source.verified_at is null or v_source.verified_at > v_now
     or (v_source.expires_at is not null and v_source.expires_at <= v_now)
     or v_source.rating is null or v_source.rating < 4.0
     or v_source.review_count is null or v_source.review_count < 50
     or v_source.seller_positive_rating is null or v_source.seller_positive_rating < 85
     or v_source.seller_months_selling is null or v_source.seller_months_selling < 6
     or v_source.badge_check_available is distinct from true then
    raise exception 'Product or seller evidence is missing, stale, or below the required quality thresholds.';
  end if;
  if lower(v_program.network) = 'jumia' and not exists (
    select 1 from jsonb_array_elements_text(coalesce(v_source.seller_badges, '[]'::jsonb)) b(value)
    where lower(trim(b.value)) in ('official store', 'verified seller')
  ) then raise exception 'A verified Jumia Official Store or Verified Seller badge is required.'; end if;
  select * into v_country_evidence from public.offer_country_evidence
    where product_offer_id = v_offer.id and country_id = v_country.id order by observed_at desc limit 1;
  if not found or v_country_evidence.verification_status <> 'verified'
     or v_country_evidence.source_url is null or v_country_evidence.source_url !~* '^https?://'
     or v_country_evidence.verified_at is null or v_country_evidence.verified_at > v_now
     or (v_country_evidence.expires_at is not null and v_country_evidence.expires_at <= v_now)
     or v_country_evidence.in_stock is distinct from true
     or v_country_evidence.delivery_available is distinct from true
     or v_country_evidence.tax_status not in ('confirmed', 'not_applicable')
     or v_country_evidence.import_status not in ('confirmed', 'not_applicable') then
    raise exception 'Current stock, delivery, tax and import evidence is incomplete for this country.';
  end if;
  select * into v_latest_price from public.price_history
    where product_offer_id = v_offer.id order by observed_at desc limit 1;
  if not found or v_latest_price.verification_status <> 'verified'
     or v_offer.price is null or v_latest_price.price <= 0 or v_latest_price.price <> v_offer.price
     or v_latest_price.currency_code <> v_offer.currency_code
     or v_latest_price.evidence_url is null or v_latest_price.evidence_url !~* '^https?://'
     or v_latest_price.verified_at is null or v_latest_price.verified_at > v_now
     or v_latest_price.observed_at > v_now - interval '6 hours'
     or (v_latest_price.expires_at is not null and v_latest_price.expires_at <= v_now) then
    raise exception 'The current offer price does not have fresh verified evidence from the last six hours.';
  end if;
  select count(*), percentile_cont(0.5) within group (order by price)
    into v_prior_count, v_reference_price
    from public.price_history
    where product_offer_id = v_offer.id and observed_at < v_latest_price.observed_at
      and verification_status = 'verified' and price > 0 and currency_code = v_offer.currency_code
      and evidence_url ~* '^https?://' and verified_at is not null and verified_at <= v_now
      and (expires_at is null or expires_at > observed_at);
  if v_prior_count < 2 or v_reference_price is null or v_reference_price <= 0 then
    raise exception 'At least two earlier verified comparable prices are required to check discount claims.';
  end if;
  if v_offer.list_price is not null and v_offer.list_price > v_offer.price then
    v_claimed_discount := ((v_offer.list_price - v_offer.price) / v_offer.list_price) * 100;
    v_actual_discount := ((v_reference_price - v_offer.price) / v_reference_price) * 100;
    if v_claimed_discount > greatest(v_actual_discount, 0) + 1 then
      raise exception 'The advertised discount is not supported by verified price history.';
    end if;
  end if;
  select exists (
    select 1 from public.product_images pi
    join lateral (select pie.* from public.product_image_evidence pie
      where pie.product_image_id = pi.id order by pie.observed_at desc limit 1) evidence on true
    where pi.product_id = p_product_id and pi.is_active = true and pi.image_url ~* '^https?://'
      and evidence.verification_status = 'verified'
      and evidence.authorization_status = 'authorized' and evidence.relevance_status = 'relevant'
      and evidence.image_valid is true and nullif(trim(evidence.attribution_text), '') is not null
      and evidence.source_url ~* '^https?://' and evidence.verified_at is not null
      and evidence.verified_at <= v_now and (evidence.expires_at is null or evidence.expires_at > v_now)
  ) into v_image_ok;
  if not coalesce(v_image_ok, false) then raise exception 'No current authorised, relevant product image with source attribution is available.'; end if;
  select * into v_translation from public.product_translations
    where product_id = p_product_id and locale = v_country.default_locale limit 1;
  if not found or nullif(trim(v_translation.description), '') is null then
    raise exception 'A non-empty product description in the destination country locale is required.';
  end if;
  select exists (
    select 1 from public.product_description_evidence de
    where de.product_id = p_product_id and de.locale = v_translation.locale
      and de.verification_status = 'verified' and de.source_url ~* '^https?://'
      and de.description_hash = md5(v_translation.description)
      and de.verified_at is not null and de.verified_at <= v_now
      and (de.expires_at is null or de.expires_at > v_now)
      and de.observed_at = (select max(newer.observed_at) from public.product_description_evidence newer
        where newer.product_id = p_product_id and newer.locale = v_translation.locale)
  ) into v_description_ok;
  if not coalesce(v_description_ok, false) then raise exception 'The product description does not have current matching source evidence.'; end if;
  update public.products set status = 'published', published_at = v_now, updated_by = v_user_id where id = p_product_id;
  insert into public.publishing_logs (product_id, action, actor_id, details)
    values (p_product_id, 'published', v_user_id,
      jsonb_build_object('country_code', p_country_code, 'offer_id', v_offer.id, 'workflow', 'admin_approved_after_fresh_validation'));
  return jsonb_build_object('product_id', p_product_id, 'status', 'published', 'country_code', p_country_code, 'published_at', v_now);
end;
$$;
revoke all on function public.publish_product_after_review(uuid, text) from public, anon;
grant execute on function public.publish_product_after_review(uuid, text) to authenticated;
commit;