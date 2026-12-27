create table deadline_subscriptions (
  id text primary key,
  grant_id uuid not null references oauth_grants(id) on delete cascade,
  member_id uuid not null references memberships(id) on delete cascade,
  destination text not null,
  last_seq integer not null,
  expires_at timestamptz not null,
  next_try timestamptz not null default now(),
  attempts integer not null default 0,
  lease uuid
);
create index deadline_pending on deadline_subscriptions(next_try);
