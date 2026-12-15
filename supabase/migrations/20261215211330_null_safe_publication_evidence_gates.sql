-- Make every required publication evidence field fail closed when NULL.
do $$
declare
  v_definition text;
begin
  select pg_get_functiondef('public.publish_product_after_review(uuid,text)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'v_offer.link_validation_status <> ''valid''', 'v_offer.link_validation_status is distinct from ''valid''');
  v_definition := replace(v_definition, 'v_source.verification_status <> ''verified''', 'v_source.verification_status is distinct from ''verified''');
  v_definition := replace(v_definition, 'v_country_evidence.verification_status <> ''verified''', 'v_country_evidence.verification_status is distinct from ''verified''');
  v_definition := replace(v_definition, 'v_latest_price.verification_status <> ''verified''', 'v_latest_price.verification_status is distinct from ''verified''');
  v_definition := replace(v_definition, 'v_country_evidence.tax_status not in', 'v_country_evidence.tax_status is null or v_country_evidence.tax_status not in');
  v_definition := replace(v_definition, 'v_country_evidence.import_status not in', 'v_country_evidence.import_status is null or v_country_evidence.import_status not in');
  v_definition := replace(v_definition, 'v_latest_price.price <= 0', 'v_latest_price.price is null or v_latest_price.price <= 0');
  v_definition := replace(v_definition, 'v_latest_price.currency_code <> v_offer.currency_code', 'v_latest_price.currency_code is distinct from v_offer.currency_code');
  v_definition := replace(v_definition, 'v_latest_price.observed_at > v_now - interval ''6 hours''', 'v_latest_price.observed_at is null or v_latest_price.observed_at > v_now - interval ''6 hours''');
  v_definition := replace(v_definition, 'jsonb_typeof(v_terms.terms_data->''serviceable_country_codes'') <> ''array''', 'coalesce(jsonb_typeof(v_terms.terms_data->''serviceable_country_codes''), ''null'') <> ''array''');
  v_definition := replace(v_definition, 'not ((v_terms.terms_data->''serviceable_country_codes'') ? p_country_code)', 'coalesce((v_terms.terms_data->''serviceable_country_codes'') ? p_country_code, false) is not true');
  if position('v_source.verification_status is distinct from ''verified''' in v_definition) = 0
     or position('v_country_evidence.tax_status is null' in v_definition) = 0
     or position('v_country_evidence.import_status is null' in v_definition) = 0
     or position('v_latest_price.observed_at is null' in v_definition) = 0
     or position('coalesce(jsonb_typeof(v_terms.terms_data->''serviceable_country_codes''), ''null'')' in v_definition) = 0 then
    raise exception 'Null-safe publication gate hardening failed.';
  end if;
  execute v_definition;
end $$;
