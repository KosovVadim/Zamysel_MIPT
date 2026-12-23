create table if not exists z_invitations (
 id uuid primary key,project_id uuid not null references z_projects(id),inviter_id uuid not null references z_credentials(id),
 name text not null,token_hash text not null unique,member_id uuid references z_credentials(id),
 expires_at timestamptz not null,used_at timestamptz,revoked boolean not null default false,created_at timestamptz not null default now()
);
alter table z_invitations enable row level security;
revoke all on z_invitations from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='anon') then
 execute 'revoke all on z_invitations from anon,authenticated';
 execute 'grant all on z_invitations to service_role';
 end if;
end $$;
