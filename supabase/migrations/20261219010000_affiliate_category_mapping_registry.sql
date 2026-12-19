-- Shared, verified affiliate-network taxonomy mappings for God First Deals.
-- Existing canonical categories are expanded to the central autobot policy set.
insert into public.categories (slug, sort_order, is_active)
select item.slug, item.sort_order, true
from (values
  ('fashion',1),('shoes',2),('bags-and-luggage',3),('jewelry-and-watches',4),
  ('fashion-accessories',5),('beauty-and-personal-care',6),('home-and-living',7),
  ('home-decor',8),('furniture',9),('kitchen-and-dining',10),('bedding-and-bath',11),
  ('home-storage-and-organization',12),('home-appliances',13),('lighting',14),
  ('garden-and-outdoor-living',15),('consumer-electronics',16),('computers-and-accessories',17),
  ('phones-and-accessories',18),('audio-and-headphones',19),('cameras-and-photography',20),
  ('office-supplies',21),('stationery-and-school-supplies',22),('books-and-media',23),
  ('toys-and-games',24),('educational-products',25),('baby-and-child-care',26),
  ('sports-and-fitness',27),('outdoor-recreation',28),('musical-instruments',29),
  ('arts-and-crafts',30),('pet-supplies',31),('automotive-accessories',32),
  ('packaged-food-and-pantry',33)
) as item(slug, sort_order)
where not exists (select 1 from public.categories c where c.slug = item.slug);

insert into public.category_translations (category_id, locale, name)
select c.id, 'en', initcap(replace(c.slug, '-', ' '))
from public.categories c
where c.slug in (
  'fashion','shoes','bags-and-luggage','jewelry-and-watches','fashion-accessories',
  'beauty-and-personal-care','home-and-living','home-decor','furniture','kitchen-and-dining',
  'bedding-and-bath','home-storage-and-organization','home-appliances','lighting',
  'garden-and-outdoor-living','consumer-electronics','computers-and-accessories',
  'phones-and-accessories','audio-and-headphones','cameras-and-photography','office-supplies',
  'stationery-and-school-supplies','books-and-media','toys-and-games','educational-products',
  'baby-and-child-care','sports-and-fitness','outdoor-recreation','musical-instruments',
  'arts-and-crafts','pet-supplies','automotive-accessories','packaged-food-and-pantry'
)
on conflict (category_id, locale) do nothing;

create table if not exists public.affiliate_category_mappings (
  id uuid primary key default gen_random_uuid(),
  network text not null check (network ~ '^[a-z0-9_-]+$'),
  affiliate_program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  feed_id text,
  source_category_id text not null,
  source_category_name text not null,
  google_product_category_id bigint not null check (google_product_category_id >= 0),
  site_category_id uuid not null references public.categories(id) on delete restrict,
  mapping_status text not null default 'pending' check (mapping_status in ('pending','verified','disabled')),
  evidence_url text,
  verified_at timestamptz,
  verified_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint affiliate_category_mapping_verification_check check (
    mapping_status <> 'verified' or
    (evidence_url like 'https://%' and verified_at is not null and verified_by is not null)
  )
);

create unique index if not exists affiliate_category_mappings_identity_idx
on public.affiliate_category_mappings (
  network, affiliate_program_id, coalesce(feed_id, '*'), source_category_id
);

create index if not exists affiliate_category_mappings_lookup_idx
on public.affiliate_category_mappings (network, affiliate_program_id, feed_id, mapping_status);

alter table public.affiliate_category_mappings enable row level security;
revoke all on public.affiliate_category_mappings from anon, authenticated;
grant all on public.affiliate_category_mappings to service_role;
