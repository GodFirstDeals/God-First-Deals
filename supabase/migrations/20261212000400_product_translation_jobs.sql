begin;

create table if not exists public.product_translation_jobs (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  source_locale text not null,
  target_locale text not null check (target_locale in ('en','fr','es','pt','ar','ha','yo','ig','sw','de','zh','hi','ja')),
  source_name text not null,
  source_short_description text,
  source_description text not null,
  source_features jsonb not null default '[]'::jsonb check (jsonb_typeof(source_features) = 'array'),
  source_hash text not null,
  translated_name text,
  translated_short_description text,
  translated_description text,
  translated_features jsonb not null default '[]'::jsonb check (jsonb_typeof(translated_features) = 'array'),
  provider text,
  status text not null default 'queued' check (status in ('queued','drafted','needs_review','approved','rejected','failed')),
  reviewer_id uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(product_id,target_locale)
);

alter table public.product_translation_jobs enable row level security;
revoke all on public.product_translation_jobs from anon, authenticated;
grant select,insert,update on public.product_translation_jobs to authenticated;

create policy "Admins manage translation jobs"
on public.product_translation_jobs
for all
to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

create index if not exists product_translation_jobs_status_idx
on public.product_translation_jobs(status, created_at);

create or replace function public.enqueue_product_translation_jobs(
  p_product_id uuid,
  p_source_locale text default 'en'
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  source_row record;
  target text;
  added integer := 0;
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access required';
  end if;

  select t.name,t.short_description,t.description,t.features
    into source_row
  from public.product_translations t
  where t.product_id = p_product_id and t.locale = p_source_locale;

  if not found or nullif(trim(source_row.name),'') is null
     or nullif(trim(source_row.description),'') is null then
    raise exception 'A complete source-language product translation is required';
  end if;

  foreach target in array array['en','fr','es','pt','ar','ha','yo','ig','sw','de','zh','hi','ja'] loop
    if target <> p_source_locale then
      insert into public.product_translation_jobs(
        product_id,source_locale,target_locale,source_name,
        source_short_description,source_description,source_features,source_hash
      ) values (
        p_product_id,p_source_locale,target,source_row.name,
        source_row.short_description,source_row.description,source_row.features,
        md5(source_row.name || coalesce(source_row.short_description,'') || source_row.description || source_row.features::text)
      )
      on conflict(product_id,target_locale) do update set
        source_locale=excluded.source_locale,
        source_name=excluded.source_name,
        source_short_description=excluded.source_short_description,
        source_description=excluded.source_description,
        source_features=excluded.source_features,
        source_hash=excluded.source_hash,
        translated_name=null,
        translated_short_description=null,
        translated_description=null,
        translated_features='[]'::jsonb,
        status='queued',
        error_message=null,
        updated_at=now()
      where product_translation_jobs.source_hash <> excluded.source_hash;
      added := added + 1;
    end if;
  end loop;
  return added;
end;
$$;

revoke all on function public.enqueue_product_translation_jobs(uuid,text) from public, anon;
grant execute on function public.enqueue_product_translation_jobs(uuid,text) to authenticated;

commit;
