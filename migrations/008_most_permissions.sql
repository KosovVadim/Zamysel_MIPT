-- Never widen existing grants. Child projects inherit expiry and revocation.
alter table most_devices add column expanded boolean not null default false,
  add column parent_hash text references most_devices(device_hash) on delete cascade;
create index most_device_parent on most_devices(parent_hash) where parent_hash is not null;

create function most_remove_grants() returns trigger language plpgsql as $$
begin
  delete from most_devices where member_id=new.id;
  return null;
end $$;
create trigger most_remove_grants after update of removed_at on memberships
  for each row when (new.removed_at is not null) execute function most_remove_grants();

-- Keep an issuance receipt until the parent expires. Retrying a project creation
-- must not grant access again after the child was explicitly disconnected.
create table most_issued (
  parent_hash text not null references most_devices(device_hash) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  primary key(parent_hash,project_id)
);
