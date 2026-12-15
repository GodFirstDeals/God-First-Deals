-- Require the source to be active, the offer to be in stock and within
-- its scheduled validity window, and Jumia's product identity to be matched.
do $$
declare
  v_definition text;
  v_old_product text := '  if v_product.status <> ''draft'' then raise exception ''Only draft products can be published.''; end if;';
  v_new_product text := '  if v_product.status <> ''draft'' then raise exception ''Only draft products can be published.''; end if;
  if v_product.source_active is distinct from true then raise exception ''The product source is not currently active.''; end if;';
  v_old_offer text := '  if not found then raise exception ''No active offer exists for this product and country.''; end if;';
  v_new_offer text := '  if not found then raise exception ''No active offer exists for this product and country.''; end if;
  if v_offer.availability is distinct from ''in_stock'' or (v_offer.starts_at is not null and v_offer.starts_at > v_now) or (v_offer.ends_at is not null and v_offer.ends_at <= v_now) then
    raise exception ''The offer is not currently available for purchase.'';
  end if;';
  v_old_jumia text := '  if lower(v_program.network) = ''jumia'' and not exists (select 1 from jsonb_array_elements_text(coalesce(v_source.seller_badges, ''[]''::jsonb)) b(value) where lower(trim(b.value)) in (''official store'', ''verified seller'')) then raise exception ''A verified Jumia Official Store or Verified Seller badge is required.''; end if;';
  v_new_jumia text := '  if lower(v_program.network) = ''jumia'' and not exists (select 1 from jsonb_array_elements_text(coalesce(v_source.seller_badges, ''[]''::jsonb)) b(value) where lower(trim(b.value)) in (''official store'', ''verified seller'')) then raise exception ''A verified Jumia Official Store or Verified Seller badge is required.''; end if;
  if lower(v_program.network) = ''jumia'' and (v_offer.product_match_status is distinct from ''matched'' or v_offer.product_match_verified_at is null) then
    raise exception ''The Jumia product identity has not passed the required destination match check.'';
  end if;';
begin
  select pg_get_functiondef('public.publish_product_after_review(uuid,text)'::regprocedure) into v_definition;
  if position('The product source is not currently active.' in v_definition) = 0 then
    if position(v_old_product in v_definition) = 0 then raise exception 'Product status gate not found.'; end if;
    v_definition := replace(v_definition,v_old_product,v_new_product);
  end if;
  if position('The offer is not currently available for purchase.' in v_definition) = 0 then
    if position(v_old_offer in v_definition) = 0 then raise exception 'Offer gate not found.'; end if;
    v_definition := replace(v_definition,v_old_offer,v_new_offer);
  end if;
  if position('The Jumia product identity has not passed the required destination match check.' in v_definition) = 0 then
    if position(v_old_jumia in v_definition) = 0 then raise exception 'Jumia badge gate not found.'; end if;
    v_definition := replace(v_definition,v_old_jumia,v_new_jumia);
  end if;
  v_definition := replace(v_definition, 'v_source.verification_status is distinct from ''verified'' or v_source.source_url', 'v_source.verification_status is distinct from ''verified'' or v_source.observed_at is null or v_source.observed_at > v_now or v_source.source_url');
  v_definition := replace(v_definition, 'v_country_evidence.verification_status is distinct from ''verified'' or v_country_evidence.source_url', 'v_country_evidence.verification_status is distinct from ''verified'' or v_country_evidence.observed_at is null or v_country_evidence.observed_at > v_now or v_country_evidence.source_url');
  v_definition := replace(v_definition, 'v_latest_price.verification_status is distinct from ''verified'' or v_offer.price is null', 'v_latest_price.verification_status is distinct from ''verified'' or v_latest_price.observed_at is null or v_latest_price.observed_at > v_now or v_offer.price is null');
  execute v_definition;
  select pg_get_functiondef('public.get_verified_country_catalogue(text,text)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, '    and o.availability = ''in_stock''', '    and o.availability = ''in_stock''
    and (o.starts_at is null or o.starts_at <= now())
    and (o.ends_at is null or o.ends_at > now())');
  execute v_definition;
end $$;
