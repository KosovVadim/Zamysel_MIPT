-- Revocation deletes pending requests as well as their receipts.
create table most_jobs (
  seq bigserial primary key,
  id uuid not null unique default gen_random_uuid(),
  pairing_id uuid not null references most_devices(pairing_id) on delete cascade,
  request_id text not null,
  body_hash text not null,
  payload jsonb,
  state text not null default 'queued' check(state in ('queued','done','failed','cancelled')),
  attempts integer not null default 0,
  ready_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  receipt jsonb,
  unique(pairing_id,request_id),
  check ((state='queued') = (payload is not null))
);
create index most_jobs_fifo on most_jobs(pairing_id,seq) where state='queued';
create index most_jobs_ready on most_jobs(ready_at,seq) where state='queued';
