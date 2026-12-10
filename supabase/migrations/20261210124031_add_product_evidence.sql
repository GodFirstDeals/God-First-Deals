
begin;

-- =========================================================
-- 1. PRODUCT AND SELLER EVIDENCE
-- Each row is a historical observation, not an overwrite.
-- =========================================================

create table public.product_source_evidence (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  affiliate_program_id uuid not null
    references public.affiliate_programs(id) on delete restrict,
  external_product_id text,
  rating numeric(3,2)
    check (rating is null or rating between 0 and 5),
  review_count integer
    check (review_count is null or review_count >= 0),
  seller_positive_rating numeric(5,2)
    check (
      seller_positive_rating is null
      or seller_positive_rating between 0 and 100
    ),
  seller_months_selling integer
    check (seller_months_selling is null or seller_months_selling >= 0),
  seller_badges jsonb not null default '[]'::jsonb
    check (jsonb_typeof(seller_badges) = 'array'),
  badge_check_available boolean,
  source_name text not null,
  source_url text,
  source_record_id text,
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'verified', 'rejected')),
  observed_at timestamptz not null default now(),
  verified_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at is null or expires_at > observed_at),
  check (
    verification_status <> 'verified'
    or (
      verified_at is not null
      and source_name <> ''
      and badge_check_available is not null
    )
  )
);

create index product_source_evidence_product_observed_idx
  on public.product_source_evidence (product_id, observed_at desc);

create index product_source_evidence_program_idx
  on public.product_source_evidence (affiliate_program_id, observed_at desc);


-- =========================================================
-- 2. COUNTRY-SPECIFIC OFFER EVIDENCE
-- Ensure evidence country matches the offer country.
-- =========================================================

alter table public.product_offers
  add constraint product_offers_id_country_unique
  unique (id, country_id);

create table public.offer_country_evidence (
  id uuid primary key default gen_random_uuid(),
  product_offer_id uuid not null,
  country_id uuid not null,
  in_stock boolean,
  delivery_available boolean,
  delivery_information jsonb not null default '{}'::jsonb
    check (jsonb_typeof(delivery_information) = 'object'),
  tax_status text not null default 'unknown'
    check (tax_status in ('unknown', 'confirmed', 'not_applicable')),
  tax_information jsonb not null default '{}'::jsonb
    check (jsonb_typeof(tax_information) = 'object'),
  import_status text not null default 'unknown'
    check (import_status in ('unknown', 'confirmed', 'not_applicable')),
  import_information jsonb not null default '{}'::jsonb
    check (jsonb_typeof(import_information) = 'object'),
  restrictions jsonb not null default '[]'::jsonb
    check (jsonb_typeof(restrictions) = 'array'),
  source_name text not null,
  source_url text,
  source_record_id text,
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'verified', 'rejected')),
  observed_at timestamptz not null default now(),
  verified_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at is null or expires_at > observed_at),
  check (
    verification_status <> 'verified'
    or (verified_at is not null and source_name <> '')
  ),
  constraint offer_country_evidence_offer_country_fk
    foreign key (product_offer_id, country_id)
    references public.product_offers(id, country_id)
    on delete cascade
);

create index offer_country_evidence_offer_country_idx
  on public.offer_country_evidence
  (product_offer_id, country_id, observed_at desc);


-- =========================================================
-- 3. IMAGE EVIDENCE AND USAGE AUTHORIZATION
-- =========================================================

create table public.product_image_evidence (
  id uuid primary key default gen_random_uuid(),
  product_image_id uuid not null
    references public.product_images(id) on delete cascade,
  source_name text not null,
  source_url text,
  authorization_status text not null default 'unknown'
    check (
      authorization_status in
      ('unknown', 'authorized', 'not_authorized', 'rejected')
    ),
  relevance_status text not null default 'unverified'
    check (
      relevance_status in
      ('unverified', 'relevant', 'irrelevant')
    ),
  image_valid boolean,
  attribution_text text,
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'verified', 'rejected')),
  observed_at timestamptz not null default now(),
  verified_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at is null or expires_at > observed_at),
  check (
    verification_status <> 'verified'
    or (
      verified_at is not null
      and source_name <> ''
      and authorization_status = 'authorized'
      and relevance_status = 'relevant'
      and image_valid = true
    )
  )
);

create index product_image_evidence_image_observed_idx
  on public.product_image_evidence (product_image_id, observed_at desc);


-- =========================================================
-- 4. DESCRIPTION SOURCE AND CLAIM EVIDENCE
-- =========================================================

create table public.product_description_evidence (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  locale text not null,
  source_name text not null,
  source_url text,
  source_record_id text,
  verified_claims jsonb not null default '[]'::jsonb
    check (jsonb_typeof(verified_claims) = 'array'),
  description_hash text,
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'verified', 'rejected')),
  observed_at timestamptz not null default now(),
  verified_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at is null or expires_at > observed_at),
  check (
    verification_status <> 'verified'
    or (verified_at is not null and source_name <> '')
  )
);

create index product_description_evidence_product_locale_idx
  on public.product_description_evidence
  (product_id, locale, observed_at desc);


-- =========================================================
-- 5. PRICE HISTORY VERIFICATION
-- Existing records remain present and default to unverified.
-- Verified prices must have a timestamp and evidence URL.
-- =========================================================

alter table public.price_history
  add column verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'verified', 'rejected')),
  add column evidence_url text,
  add column verified_at timestamptz,
  add column expires_at timestamptz,
  add constraint price_history_expiry_after_observation
    check (expires_at is null or expires_at > observed_at),
  add constraint price_history_verified_has_timestamp
    check (
      verification_status <> 'verified'
      or (
        verified_at is not null
        and evidence_url is not null
        and evidence_url <> ''
      )
    );

create index price_history_verification_idx
  on public.price_history
  (product_offer_id, verification_status, observed_at desc);


-- =========================================================
-- 6. ROW LEVEL SECURITY
-- Evidence is private to authenticated administrators.
-- No public read access and no update/delete policies.
-- =========================================================

alter table public.product_source_evidence enable row level security;
alter table public.offer_country_evidence enable row level security;
alter table public.product_image_evidence enable row level security;
alter table public.product_description_evidence enable row level security;

create policy "Admins can read product source evidence"
  on public.product_source_evidence
  for select to authenticated
  using (public.is_admin());

create policy "Admins can insert product source evidence"
  on public.product_source_evidence
  for insert to authenticated
  with check (public.is_admin());

create policy "Admins can read offer country evidence"
  on public.offer_country_evidence
  for select to authenticated
  using (public.is_admin());

create policy "Admins can insert offer country evidence"
  on public.offer_country_evidence
  for insert to authenticated
  with check (public.is_admin());

create policy "Admins can read product image evidence"
  on public.product_image_evidence
  for select to authenticated
  using (public.is_admin());

create policy "Admins can insert product image evidence"
  on public.product_image_evidence
  for insert to authenticated
  with check (public.is_admin());

create policy "Admins can read product description evidence"
  on public.product_description_evidence
  for select to authenticated
  using (public.is_admin());

create policy "Admins can insert product description evidence"
  on public.product_description_evidence
  for insert to authenticated
  with check (public.is_admin());

grant select, insert on public.product_source_evidence,
  public.offer_country_evidence,
  public.product_image_evidence,
  public.product_description_evidence
  to authenticated;

commit;
