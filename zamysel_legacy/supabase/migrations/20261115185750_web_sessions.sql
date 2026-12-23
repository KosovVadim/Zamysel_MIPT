create table if not exists z_web_sessions (
 id uuid primary key, credential_id uuid not null references z_credentials(id),
 login_hash text unique, session_hash text unique, expires_at timestamptz not null
);
create table if not exists z_web_access (
 owner_id uuid references z_credentials(id),
 credential_id uuid references z_credentials(id), primary key(owner_id,credential_id)
);
create table if not exists z_web_transfers (
 ticket uuid primary key references z_transfers(id) on delete cascade,
 session_id uuid not null references z_web_sessions(id) on delete cascade,
 token_hash text not null
);
alter table z_web_sessions enable row level security;
alter table z_web_access enable row level security;
alter table z_web_transfers enable row level security;
revoke all on z_web_sessions,z_web_access,z_web_transfers from public;
create or replace function public.zamysel_web_transfer(p_hash text,p_ticket uuid,p_method text)
returns table(object_key text,size integer,mime text,direction text)
language sql security invoker set search_path=public,pg_temp as $$
 select g.* from z_web_transfers w
 join z_web_sessions s on s.id=w.session_id
 join z_credentials root on root.id=s.credential_id and not root.revoked
 join z_transfers t on t.id=w.ticket
 join z_web_access a on a.owner_id=s.credential_id and a.credential_id=t.credential_id
 join z_credentials c on c.id=a.credential_id
 cross join lateral zamysel_authorize_transfer(c.token_hash,p_ticket,p_method) g
 where w.ticket=p_ticket and w.token_hash=p_hash and s.session_hash is not null and s.expires_at>now();
$$;
revoke all on function public.zamysel_web_transfer(text,uuid,text) from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='anon') then
  execute 'revoke all on z_web_sessions,z_web_access,z_web_transfers from anon,authenticated';
  execute 'grant all on z_web_sessions,z_web_access,z_web_transfers to service_role';
  execute 'revoke all on function public.zamysel_web_transfer(text,uuid,text) from anon,authenticated';
  execute 'grant execute on function public.zamysel_web_transfer(text,uuid,text) to service_role';
 end if;
end $$;
