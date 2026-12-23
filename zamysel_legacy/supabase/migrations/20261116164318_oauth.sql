create table if not exists z_oauth_clients(id text primary key,name text not null,redirect_uris jsonb not null,created_at timestamptz not null default now());
create table if not exists z_oauth_requests(id text primary key,client_id text not null references z_oauth_clients(id),redirect_uri text not null,state text not null,challenge text not null,resource text not null,expires_at timestamptz not null,used boolean not null default false);
create table if not exists z_oauth_grants(id uuid primary key,client_id text not null references z_oauth_clients(id),owner_id uuid not null references z_credentials(id),credential_id uuid not null references z_credentials(id),resource text not null,revoked boolean not null default false);
create table if not exists z_oauth_codes(hash text primary key,request_id text not null references z_oauth_requests(id),grant_id uuid not null references z_oauth_grants(id),expires_at timestamptz not null,used boolean not null default false);
create table if not exists z_oauth_tokens(id uuid primary key,grant_id uuid not null references z_oauth_grants(id),access_hash text not null unique,refresh_hash text not null unique,expires_at timestamptz not null,refresh_expires_at timestamptz not null,refresh_used boolean not null default false);
alter table z_oauth_clients enable row level security;
alter table z_oauth_requests enable row level security;
alter table z_oauth_grants enable row level security;
alter table z_oauth_codes enable row level security;
alter table z_oauth_tokens enable row level security;
revoke all on z_oauth_clients,z_oauth_requests,z_oauth_grants,z_oauth_codes,z_oauth_tokens from public;
create or replace function public.zamysel_authorize_transfer(p_hash text,p_ticket uuid,p_method text)
returns table(object_key text,size integer,mime text,direction text)
language sql security definer set search_path=public,pg_temp as $$
 select t.object_key,t.size,t.mime,t.direction from z_transfers t join z_credentials c on c.id=t.credential_id
 where t.id=p_ticket and not c.revoked and c.project_id=t.project_id and t.expires_at>now()
 and (c.token_hash=p_hash or exists(
  select 1 from z_oauth_tokens ot join z_oauth_grants g on g.id=ot.grant_id
  join z_credentials owner on owner.id=g.owner_id
  join z_web_access a on a.owner_id=g.owner_id and a.credential_id=g.credential_id
  where ot.access_hash=p_hash and ot.expires_at>now() and not g.revoked and not owner.revoked and g.credential_id=c.id
 ))
 and ((p_method='PUT' and t.direction='upload' and c.role='admin' and not t.committed)
 or(p_method='GET' and t.direction='download' and exists(select 1 from z_files f where f.project_id=t.project_id and f.path=t.path and not f.deleted and f.object_key=t.object_key and f.version=t.expected_version)));
$$;
revoke all on function public.zamysel_authorize_transfer(text,uuid,text) from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='anon') then
  execute 'revoke all on z_oauth_clients,z_oauth_requests,z_oauth_grants,z_oauth_codes,z_oauth_tokens from anon,authenticated';
  execute 'grant all on z_oauth_clients,z_oauth_requests,z_oauth_grants,z_oauth_codes,z_oauth_tokens to service_role';
  execute 'revoke all on function public.zamysel_authorize_transfer(text,uuid,text) from anon,authenticated';
  execute 'grant execute on function public.zamysel_authorize_transfer(text,uuid,text) to service_role';
 end if;
end $$;
