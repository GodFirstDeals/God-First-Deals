-- Independent publication guard: an admin approval or an earlier "eligible"
-- result is not sufficient. A product must have at least one currently
-- publishable country offer with fresh source, country, image and description
-- evidence. The country catalogue RPC still filters each visitor's country.

create or replace function public.enforce_fresh_publication_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_has_publishable_country boolean := false;
begin
  if new.status <> 'published' or old.status = 'published' then
    return new;
  end if;

  if new.source_active is distinct from true then
    raise exception 'Publication blocked: marketplace source is not active.';
  end if;

  select exists (
    select 1
    from public.product_offers o
    join public.countries c
      on c.id = o.country_id
     and c.is_active is true
     and c.currency_code = o.currency_code
    join public.affiliate_programs ap
      on ap.id = o.affiliate_program_id
     and ap.is_active is true
    join public.affiliate_accounts aa
      on aa.id = o.affiliate_account_id
     and aa.affiliate_program_id = o.affiliate_program_id
     and aa.status = 'active'
    join public.affiliate_program_terms apt
      on apt.affiliate_program_id = ap.id
     and apt.verification_status = 'verified'
     and apt.source_url ~* '^https://'
     and apt.reviewed_at <= v_now
     and apt.reviewed_at >= v_now - interval '90 days'
     and (apt.expires_at is null or apt.expires_at > v_now)
     and jsonb_typeof(apt.terms_data->'serviceable_country_codes') = 'array'
     and (apt.terms_data->'serviceable_country_codes') ? c.code
    join public.affiliate_program_service_areas asa
      on asa.affiliate_program_id = ap.id
     and asa.country_id = c.id
     and asa.verification_status = 'verified'
     and asa.source_url ~* '^https://'
     and asa.verified_at <= v_now
     and asa.verified_at >= v_now - interval '90 days'
     and (asa.expires_at is null or asa.expires_at > v_now)
    join lateral (
      select e.* from public.offer_country_evidence e
      where e.product_offer_id = o.id and e.country_id = c.id
      order by e.observed_at desc limit 1
    ) ce on ce.verification_status = 'verified'
       and ce.source_url ~* '^https://'
       and ce.observed_at <= v_now
       and ce.observed_at >= v_now - interval '24 hours'
       and ce.verified_at <= v_now
       and ce.verified_at >= ce.observed_at
       and (ce.expires_at is null or ce.expires_at > v_now)
       and ce.in_stock is true
       and ce.delivery_available is true
       and ce.tax_status in ('confirmed','not_applicable')
       and ce.import_status in ('confirmed','not_applicable')
    join lateral (
      select ph.* from public.price_history ph
      where ph.product_offer_id = o.id
      order by ph.observed_at desc limit 1
    ) ph on ph.verification_status = 'verified'
       and ph.price = o.price
       and ph.currency_code = o.currency_code
       and ph.price > 0
       and ph.evidence_url ~* '^https://'
       and ph.observed_at <= v_now
       and ph.observed_at >= v_now - interval '6 hours'
       and ph.verified_at <= v_now
       and ph.verified_at >= ph.observed_at
       and (ph.expires_at is null or ph.expires_at > v_now)
    join lateral (
      select pse.* from public.product_source_evidence pse
      where pse.product_id = new.id
        and pse.affiliate_program_id = o.affiliate_program_id
      order by pse.observed_at desc limit 1
    ) pse on pse.verification_status = 'verified'
       and pse.source_url ~* '^https://'
       and pse.observed_at <= v_now
       and pse.observed_at >= v_now - interval '30 days'
       and pse.verified_at <= v_now
       and pse.verified_at >= pse.observed_at
       and (pse.expires_at is null or pse.expires_at > v_now)
       and pse.rating >= 4.0
       and pse.review_count >= 50
       and pse.seller_positive_rating >= 85
       and pse.seller_months_selling >= 6
       and pse.badge_check_available is not null
       and (
         (lower(ap.network) = 'jumia' and pse.badge_check_available is true
          and exists (
            select 1 from jsonb_array_elements_text(coalesce(pse.seller_badges, '[]'::jsonb)) b(value)
            where lower(trim(b.value)) in ('official store','verified seller')
          ))
         or
         (lower(ap.network) = 'aliexpress' and pse.badge_check_available is true
          and exists (
            select 1 from jsonb_array_elements_text(coalesce(pse.seller_badges, '[]'::jsonb)) b(value)
            where lower(trim(b.value)) in ('top brand','choice')
          ))
         or
         (lower(ap.network) not in ('jumia','aliexpress')
          and (pse.badge_check_available is false
            or (pse.badge_check_available is true
                and jsonb_array_length(coalesce(pse.seller_badges, '[]'::jsonb)) > 0)))
       )
    where o.product_id = new.id
      and o.is_active is true
      and o.availability = 'in_stock'
      and (o.starts_at is null or o.starts_at <= v_now)
      and (o.ends_at is null or o.ends_at > v_now)
      and o.link_validation_status = 'valid'
      and o.affiliate_url ~* '^https://'
      and o.link_validated_at <= v_now
      and o.link_validated_at >= v_now - interval '24 hours'
      and o.link_validation_http_status between 200 and 399
      and (o.link_validation_final_url is null or o.link_validation_final_url ~* '^https://')
      and (
        lower(ap.network) <> 'jumia'
        or (
          o.product_match_status = 'matched'
          and o.product_match_verified_at <= v_now
          and o.product_match_verified_at >= v_now - interval '30 days'
        )
      )
      and exists (
        select 1
        from public.product_images pi
        join lateral (
          select pie.* from public.product_image_evidence pie
          where pie.product_image_id = pi.id
          order by pie.observed_at desc limit 1
        ) pie on pie.verification_status = 'verified'
          and pie.authorization_status = 'authorized'
          and pie.relevance_status = 'relevant'
          and pie.image_valid is true
          and nullif(trim(pie.attribution_text), '') is not null
          and pie.source_url ~* '^https://'
          and pie.observed_at <= v_now
          and pie.observed_at >= v_now - interval '90 days'
          and pie.verified_at <= v_now
          and pie.verified_at >= pie.observed_at
          and (pie.expires_at is null or pie.expires_at > v_now)
        where pi.product_id = new.id
          and pi.is_active is true
          and pi.image_url ~* '^https://'
      )
      and exists (
        select 1
        from public.product_translations t
        join public.product_description_evidence de
          on de.product_id = t.product_id
         and de.locale = t.locale
         and de.verification_status = 'verified'
         and de.source_url ~* '^https://'
         and de.description_hash = md5(t.description)
         and de.observed_at <= v_now
         and de.observed_at >= v_now - interval '90 days'
         and de.verified_at <= v_now
         and de.verified_at >= de.observed_at
         and (de.expires_at is null or de.expires_at > v_now)
        where t.product_id = new.id
          and t.locale = c.default_locale
          and nullif(trim(t.description), '') is not null
          and de.observed_at = (
            select max(latest.observed_at)
            from public.product_description_evidence latest
            where latest.product_id = t.product_id
              and latest.locale = t.locale
          )
      )
  ) into v_has_publishable_country;

  if not v_has_publishable_country then
    raise exception 'Publication blocked: no country offer currently passes the independent freshness, seller, advertiser, affiliate-link, delivery, image and description checks.';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_fresh_publication_evidence() from public, anon, authenticated;
drop trigger if exists products_fresh_publication_guard on public.products;
create trigger products_fresh_publication_guard
before update of status on public.products
for each row execute function public.enforce_fresh_publication_evidence();

comment on function public.enforce_fresh_publication_evidence() is
'Independent database trigger that blocks publication unless at least one country offer has current, verified evidence. Does not replace country-specific catalogue filtering.';
