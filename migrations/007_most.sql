-- Delegation is bound to the granting browser session and a single membership.
create table if not exists most_devices (
  device_hash text primary key,
  project_id uuid not null,
  challenge_hash text unique,
  member_id uuid references memberships(id) on delete cascade,
  session_hash text references sessions(token_hash) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists most_device_expiry on most_devices(expires_at);
alter table most_devices add column pairing_id uuid not null default gen_random_uuid() unique,
  add column started_at timestamptz not null default now(),
  add column activated_at timestamptz;

-- Wake subscribers only after commit. The cursor journal remains authoritative.
create function most_wake() returns trigger language plpgsql as $$
begin
  if TG_OP = 'DELETE' then
    perform pg_notify('most_change', old.project_id::text);
  else
    perform pg_notify('most_change', new.project_id::text);
  end if;
  return null;
end $$;
create trigger most_events after insert on events for each row execute function most_wake();
create trigger most_revoke after delete on most_devices for each row
  when (old.member_id is not null) execute function most_wake();
create trigger most_leave after update of removed_at on memberships for each row execute function most_wake();
