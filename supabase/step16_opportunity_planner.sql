-- Step 16: Seasonal Opportunity Planner
-- Three new tables. Logged-in users can read them; only the server (service role) writes.

create table if not exists public.opportunity_events (
  slug        text primary key,                 -- name + date, used to find duplicates
  name        text not null check (char_length(name) between 2 and 120),
  starts_on   date not null,
  ends_on     date,
  countries   text[] not null default '{}',
  kind        text not null default 'cultural',
  source      text not null check (source in ('rule', 'holiday_api', 'ai')),
  source_url  text,
  base_score  smallint not null default 30 check (base_score between 0 and 100),
  verified    boolean not null default true,    -- false for events found by AI until a person checks them
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);
create index if not exists opportunity_events_starts_on_idx on public.opportunity_events (starts_on);

create table if not exists public.opportunity_insights (
  event_slug   text primary key references public.opportunity_events (slug) on delete cascade,
  data         jsonb not null,
  score        smallint not null check (score between 0 and 100),
  model        text,
  generated_at timestamptz not null default now()
);

create table if not exists public.opportunity_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null default 'running' check (status in ('running', 'ok', 'failed')),
  added       integer not null default 0,
  updated     integer not null default 0,
  analysed    integer not null default 0,
  discovered  integer not null default 0,
  error       text
);
create index if not exists opportunity_runs_started_idx on public.opportunity_runs (started_at desc);

alter table public.opportunity_events   enable row level security;
alter table public.opportunity_insights enable row level security;
alter table public.opportunity_runs     enable row level security;

drop policy if exists "Logged-in users read events" on public.opportunity_events;
create policy "Logged-in users read events" on public.opportunity_events
  for select to authenticated using (true);
drop policy if exists "Logged-in users read insights" on public.opportunity_insights;
create policy "Logged-in users read insights" on public.opportunity_insights
  for select to authenticated using (true);
drop policy if exists "Logged-in users read runs" on public.opportunity_runs;
create policy "Logged-in users read runs" on public.opportunity_runs
  for select to authenticated using (true);

-- Start a daily update only if none is running and none finished in the last 20 hours.
-- Returns the new run id, or null when there is nothing to do. One caller at a time.
create or replace function public.start_opportunity_run(force boolean default false)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('opportunity_runs'));
  -- a run that stopped answering for 15 minutes is treated as failed
  update opportunity_runs set status = 'failed', finished_at = now(), error = 'timed out'
    where status = 'running' and started_at < now() - interval '15 minutes';
  if exists (select 1 from opportunity_runs where status = 'running') then
    return null;
  end if;
  if not force and exists (
    select 1 from opportunity_runs where status = 'ok' and finished_at > now() - interval '20 hours'
  ) then
    return null;
  end if;
  insert into opportunity_runs default values returning id into new_id;
  return new_id;
end;
$$;

revoke all on function public.start_opportunity_run(boolean) from public, anon, authenticated;
grant execute on function public.start_opportunity_run(boolean) to service_role;
