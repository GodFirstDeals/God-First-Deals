-- Require verified advertiser terms and service-area approval in both
-- the final publication RPC and the public country catalogue.
do $$
declare
  v_definition text;
  v_old_decl text := '  v_offer public.product_offers%rowtype; v_program public.affiliate_programs%rowtype;';
  v_new_decl text := '  v_offer public.product_offers%rowtype; v_program public.affiliate_programs%rowtype; v_terms public.affiliate_program_terms%rowtype;';
  v_old_publish text := '  if not found or v_program.is_active is distinct from true then raise exception ''The affiliate programme is not active.''; end if;';
  v_new_publish text := '  if not found or v_program.is_active is distinct from true then raise exception ''The affiliate programme is not active.''; end if;
  select * into v_terms from public.affiliate_program_terms where affiliate_program_id = v_program.id;
  if not found or v_terms.verification_status <> ''verified'' or v_terms.source_url is null or v_terms.source_url !~* ''^https?://'' or v_terms.reviewed_at is null or v_terms.reviewed_at > v_now or (v_terms.expires_at is not null and v_terms.expires_at <= v_now) or jsonb_typeof(v_terms.terms_data->''serviceable_country_codes'') <> ''array'' or not ((v_terms.terms_data->''serviceable_country_codes'') ? p_country_code) then
    raise exception ''Current verified affiliate programme terms do not authorise this destination country.'';
  end if;
  if not exists (select 1 from public.affiliate_program_service_areas sa where sa.affiliate_program_id = v_program.id and sa.country_id = v_country.id and sa.verification_status = ''verified'' and sa.source_url ~* ''^https?://'' and sa.verified_at is not null and sa.verified_at <= v_now and (sa.expires_at is null or sa.expires_at > v_now)) then
    raise exception ''No current verified advertiser service-area approval exists for this destination country.'';
  end if;';
  v_old_catalogue text := '    and ap.is_active = true
    and aa.status = ''active''';
  v_new_catalogue text := '    and ap.is_active = true
    and exists (
      select 1 from public.affiliate_program_terms apt
      where apt.affiliate_program_id = ap.id
        and apt.verification_status = ''verified''
        and apt.source_url ~* ''^https?://''
        and apt.reviewed_at is not null and apt.reviewed_at <= now()
        and (apt.expires_at is null or apt.expires_at > now())
        and jsonb_typeof(apt.terms_data->''serviceable_country_codes'') = ''array''
        and (apt.terms_data->''serviceable_country_codes'') ? c.code
    )
    and exists (
      select 1 from public.affiliate_program_service_areas asa
      where asa.affiliate_program_id = ap.id and asa.country_id = c.id
        and asa.verification_status = ''verified''
        and asa.source_url ~* ''^https?://''
        and asa.verified_at is not null and asa.verified_at <= now()
        and (asa.expires_at is null or asa.expires_at > now())
    )
    and aa.status = ''active''';
begin
  select pg_get_functiondef('public.publish_product_after_review(uuid,text)'::regprocedure) into v_definition;
  if position('Current verified affiliate programme terms do not authorise this destination country.' in v_definition) = 0 then
    if position(v_old_decl in v_definition) = 0 or position(v_old_publish in v_definition) = 0 then
      raise exception 'Could not safely apply publication country safeguards.';
    end if;
    v_definition := replace(v_definition, v_old_decl, v_new_decl);
    v_definition := replace(v_definition, v_old_publish, v_new_publish);
    execute v_definition;
  end if;

  select pg_get_functiondef('public.get_verified_country_catalogue(text,text)'::regprocedure) into v_definition;
  if position('affiliate_program_terms' in v_definition) = 0 or position('affiliate_program_service_areas' in v_definition) = 0 then
    if position(v_old_catalogue in v_definition) = 0 then
      raise exception 'Could not safely apply public catalogue country safeguards.';
    end if;
    v_definition := replace(v_definition, v_old_catalogue, v_new_catalogue);
    execute v_definition;
  end if;

  drop policy if exists "Users can read their own admin membership" on public.admin_users;
  create policy "Users can read their own admin membership"
    on public.admin_users for select to authenticated
    using (user_id = (select auth.uid()));
end $$;
