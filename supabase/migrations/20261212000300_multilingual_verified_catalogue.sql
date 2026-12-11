begin;

-- Public catalogue reads are served only when the selected country's latest
-- evidence confirms stock, delivery, tax/import status, a valid affiliate link,
-- a current authorised image, a matching sourced description and a fresh price.
drop function if exists public.get_verified_country_catalogue(text);

create function public.get_verified_country_catalogue(p_country_code text, p_locale text)
returns table (
  product_id uuid,
  slug text,
  is_trending boolean,
  published_at timestamptz,
  name text,
  short_description text,
  description text,
  image_url text,
  alt_text text,
  affiliate_url text,
  price numeric,
  currency_code text,
  network text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.slug,
    p.is_trending,
    p.published_at,
    t.name,
    t.short_description,
    t.description,
    image.image_url,
    image.alt_text,
    o.affiliate_url,
    o.price,
    o.currency_code,
    ap.network
  from public.products p
  join public.product_translations t on t.product_id = p.id
  join public.countries c on c.code = upper(trim(p_country_code))
  join public.product_offers o on o.product_id = p.id and o.country_id = c.id
  join public.affiliate_programs ap on ap.id = o.affiliate_program_id
  join public.affiliate_accounts aa
    on aa.id = o.affiliate_account_id
   and aa.affiliate_program_id = o.affiliate_program_id
  join lateral (
    select oce.*
    from public.offer_country_evidence oce
    where oce.product_offer_id = o.id and oce.country_id = c.id
    order by oce.observed_at desc
    limit 1
  ) delivery on true
  join lateral (
    select pi.image_url, pi.alt_text
    from public.product_images pi
    where pi.product_id = p.id
      and pi.is_active = true
      and pi.image_url ~* '^https?://'
      and exists (
        select 1
        from public.product_image_evidence pie
        where pie.product_image_id = pi.id
          and pie.verification_status = 'verified'
          and pie.authorization_status = 'authorized'
          and pie.relevance_status = 'relevant'
          and pie.image_valid is true
          and nullif(trim(pie.attribution_text), '') is not null
          and pie.source_url ~* '^https?://'
          and pie.verified_at is not null
          and pie.verified_at <= now()
          and (pie.expires_at is null or pie.expires_at > now())
          and pie.observed_at = (
            select max(latest.observed_at)
            from public.product_image_evidence latest
            where latest.product_image_id = pi.id
          )
      )
    order by pi.is_primary desc, pi.position asc
    limit 1
  ) image on true
  join lateral (
    select ph.*
    from public.price_history ph
    where ph.product_offer_id = o.id
    order by ph.observed_at desc
    limit 1
  ) current_price on true
  where p.status = 'published'
    and c.code = upper(trim(p_country_code))
    and lower(split_part(t.locale, '-', 1)) = lower(trim(p_locale))
    and lower(trim(p_locale)) in ('en','fr','es','pt','ar','ha','yo','ig','sw','de','zh','hi','ja')
    and c.is_active = true
    and o.is_active = true
    and o.availability = 'in_stock'
    and o.currency_code = c.currency_code
    and o.link_validation_status = 'valid'
    and o.affiliate_url ~* '^https?://'
    and o.link_validated_at is not null
    and ap.is_active = true
    and aa.status = 'active'
    and delivery.verification_status = 'verified'
    and delivery.in_stock is true
    and delivery.delivery_available is true
    and delivery.tax_status in ('confirmed','not_applicable')
    and delivery.import_status in ('confirmed','not_applicable')
    and delivery.source_url ~* '^https?://'
    and delivery.verified_at is not null
    and delivery.verified_at <= now()
    and (delivery.expires_at is null or delivery.expires_at > now())
    and current_price.verification_status = 'verified'
    and current_price.price = o.price
    and current_price.currency_code = o.currency_code
    and current_price.evidence_url ~* '^https?://'
    and current_price.verified_at is not null
    and current_price.verified_at <= now()
    and current_price.observed_at >= now() - interval '6 hours'
    and (current_price.expires_at is null or current_price.expires_at > now())
    and (
      select count(*)
      from public.price_history prior
      where prior.product_offer_id = o.id
        and prior.observed_at < current_price.observed_at
        and prior.verification_status = 'verified'
        and prior.price > 0
        and prior.currency_code = o.currency_code
        and prior.evidence_url ~* '^https?://'
        and prior.verified_at is not null
        and prior.verified_at <= now()
        and (prior.expires_at is null or prior.expires_at > prior.observed_at)
    ) >= 2
    and exists (
      select 1
      from public.product_source_evidence pse
      where pse.product_id = p.id
        and pse.affiliate_program_id = o.affiliate_program_id
        and pse.verification_status = 'verified'
        and pse.rating >= 4.0
        and pse.review_count >= 50
        and pse.seller_positive_rating >= 85
        and pse.seller_months_selling >= 6
        and pse.badge_check_available is true
        and pse.source_url ~* '^https?://'
        and pse.verified_at is not null
        and pse.verified_at <= now()
        and (pse.expires_at is null or pse.expires_at > now())
        and pse.observed_at = (
          select max(latest.observed_at)
          from public.product_source_evidence latest
          where latest.product_id = p.id
            and latest.affiliate_program_id = o.affiliate_program_id
        )
        and (
          lower(ap.network) <> 'jumia'
          or exists (
            select 1
            from jsonb_array_elements_text(coalesce(pse.seller_badges, '[]'::jsonb)) badge(value)
            where lower(trim(badge.value)) in ('official store','verified seller')
          )
        )
    )
    and nullif(trim(t.description), '') is not null
    and exists (
      select 1
      from public.product_description_evidence de
      where de.product_id = p.id
        and de.locale = t.locale
        and de.verification_status = 'verified'
        and de.source_url ~* '^https?://'
        and de.description_hash = md5(t.description)
        and de.verified_at is not null
        and de.verified_at <= now()
        and (de.expires_at is null or de.expires_at > now())
        and de.observed_at = (
          select max(latest.observed_at)
          from public.product_description_evidence latest
          where latest.product_id = p.id and latest.locale = t.locale
        )
    )
  order by p.published_at desc;
$$;

revoke all on function public.get_verified_country_catalogue(text, text) from public;
grant execute on function public.get_verified_country_catalogue(text, text) to anon, authenticated;

commit;
