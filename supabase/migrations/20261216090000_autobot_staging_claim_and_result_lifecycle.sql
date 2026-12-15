alter table public.autobot_candidate_staging
  add column if not exists product_id uuid references public.products(id) on delete set null,
  add column if not exists processing_started_at timestamptz,
  add column if not exists processed_at timestamptz,
  add column if not exists failure_reason text,
  add column if not exists attempt_count integer not null default 0;

alter table public.autobot_candidate_staging
  drop constraint if exists autobot_candidate_staging_stage_status_check;

alter table public.autobot_candidate_staging
  add constraint autobot_candidate_staging_stage_status_check
  check (stage_status in ('draft','held','rejected','processing','published','failed'));

alter table public.autobot_candidate_staging
  add constraint autobot_candidate_staging_attempt_count_check
  check (attempt_count >= 0);

create index if not exists autobot_candidate_staging_claim_idx
  on public.autobot_candidate_staging (stage_status, created_at)
  where stage_status = 'draft';

create or replace function public.claim_autobot_staging_batch(p_limit integer default 10)
returns setof public.autobot_candidate_staging
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role is required.';
  end if;

  if p_limit is null or p_limit < 1 or p_limit > 25 then
    raise exception 'Batch size must be between 1 and 25.';
  end if;

  update public.autobot_candidate_staging
  set stage_status = case when attempt_count >= 3 then 'failed' else 'draft' end,
      processing_started_at = null,
      failure_reason = case when attempt_count >= 3
        then 'Processing lease expired three times; manual investigation required.'
        else 'Previous worker lease expired; candidate returned to queue.' end,
      updated_at = now()
  where stage_status = 'processing'
    and processing_started_at < now() - interval '20 minutes';

  return query
  with candidates as (
    select s.id
    from public.autobot_candidate_staging s
    where s.stage_status = 'draft'
      and s.validation_result ->> 'eligible' = 'true'
      and s.attempt_count < 3
    order by s.created_at asc
    for update skip locked
    limit p_limit
  )
  update public.autobot_candidate_staging s
  set stage_status = 'processing',
      processing_started_at = now(),
      processed_at = null,
      failure_reason = null,
      attempt_count = s.attempt_count + 1,
      updated_at = now()
  from candidates c
  where s.id = c.id
  returning s.*;
end;
$function$;

create or replace function public.complete_autobot_staging_candidate(
  p_staging_id uuid,
  p_product_id uuid,
  p_failure_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_stage public.autobot_candidate_staging%rowtype;
  v_product public.products%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role is required.';
  end if;

  select * into v_stage
  from public.autobot_candidate_staging
  where id = p_staging_id
  for update;

  if not found then
    raise exception 'Staged candidate was not found.';
  end if;

  if v_stage.stage_status <> 'processing' then
    raise exception 'Candidate is not currently claimed by a worker.';
  end if;

  if nullif(trim(coalesce(p_failure_reason, '')), '') is not null then
    update public.autobot_candidate_staging
    set stage_status = 'failed',
        failure_reason = left(trim(p_failure_reason), 2000),
        processed_at = now(),
        processing_started_at = null,
        updated_at = now()
    where id = p_staging_id;

    return jsonb_build_object('staging_id', p_staging_id, 'status', 'failed');
  end if;

  if p_product_id is null then
    raise exception 'A published product ID is required for successful completion.';
  end if;

  select * into v_product
  from public.products
  where id = p_product_id
  for update;

  if not found or v_product.status <> 'published' or v_product.published_at is null then
    raise exception 'Candidate cannot complete: linked product is not published.';
  end if;

  if not exists (
    select 1
    from public.product_source_evidence e
    where e.product_id = p_product_id
      and e.affiliate_program_id = v_stage.program_id
      and e.external_product_id = v_stage.external_product_id
      and e.verification_status = 'verified'
  ) then
    raise exception 'Published product does not have matching verified marketplace identity evidence.';
  end if;

  update public.autobot_candidate_staging
  set stage_status = 'published',
      product_id = p_product_id,
      failure_reason = null,
      processed_at = now(),
      processing_started_at = null,
      updated_at = now()
  where id = p_staging_id;

  return jsonb_build_object(
    'staging_id', p_staging_id,
    'product_id', p_product_id,
    'status', 'published'
  );
end;
$function$;

revoke all on function public.claim_autobot_staging_batch(integer) from public, anon, authenticated;
revoke all on function public.complete_autobot_staging_candidate(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_autobot_staging_batch(integer) to service_role;
grant execute on function public.complete_autobot_staging_candidate(uuid, uuid, text) to service_role;

comment on function public.claim_autobot_staging_batch(integer) is
  'Atomically leases eligible staged candidates to the private service-role worker; expired leases are safely retried up to three attempts.';
comment on function public.complete_autobot_staging_candidate(uuid, uuid, text) is
  'Records worker outcome; successful completion requires a published product and matching verified marketplace identity evidence.';
