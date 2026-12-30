-- Existing approvals retain their prior scope.
alter table most_devices add column automation boolean not null default false;
create table most_batches (
  pairing_id uuid not null references most_devices(pairing_id) on delete cascade,
  request_id text not null,
  body_hash text not null,
  primary key(pairing_id,request_id)
);
