alter table public.autobot_connector_requests
  add column if not exists reviewed_by uuid references auth.users(id) on delete set null;

create index if not exists autobot_connector_requests_reviewed_by_idx
  on public.autobot_connector_requests(reviewed_by)
  where reviewed_by is not null;
