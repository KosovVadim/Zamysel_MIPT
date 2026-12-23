-- Text and metadata are private. Clients never receive a DB or service-role key.
create table if not exists public.z_projects (
  id uuid primary key, name text not null, revision integer not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.z_credentials (
  id uuid primary key, project_id uuid references public.z_projects(id),
  name text not null, role text not null check (role in ('bootstrap','admin','member')),
  token_hash text not null unique check (length(token_hash) = 64),
  revoked boolean not null default false, created_at timestamptz not null default now(),
  check ((role = 'bootstrap') = (project_id is null))
);
create index if not exists z_credentials_project on public.z_credentials(project_id);
create table if not exists public.z_documents (
  project_id uuid not null references public.z_projects(id), path text not null,
  body text not null, version integer not null, deleted boolean not null default false,
  primary key (project_id,path), check (octet_length(body) <= 65536)
);
create table if not exists public.z_files (
  project_id uuid not null references public.z_projects(id), path text not null,
  object_key text, size integer not null, mime text not null,
  version integer not null, deleted boolean not null default false,
  primary key (project_id,path), check(size >= 0 and size <= 26214400)
);
-- Minimal sync feed, not a product event log: only path/revision/deletion.
create table if not exists public.z_changes (
  project_id uuid not null references public.z_projects(id), revision integer not null,
  path text not null, deleted boolean not null, primary key(project_id,revision)
);
create index if not exists z_changes_path on public.z_changes(project_id,path,revision desc);
create table if not exists public.z_transfers (
  id uuid primary key, project_id uuid not null references public.z_projects(id),
  credential_id uuid not null references public.z_credentials(id),
  direction text not null check (direction in ('upload','download')),
  path text not null, object_key text not null, expected_version integer not null,
  size integer not null check(size > 0 and size <= 26214400), mime text not null,
  expires_at timestamptz not null, committed boolean not null default false
);
alter table public.z_projects enable row level security;
alter table public.z_credentials enable row level security;
alter table public.z_documents enable row level security;
alter table public.z_files enable row level security;
alter table public.z_changes enable row level security;
alter table public.z_transfers enable row level security;
revoke all on public.z_projects, public.z_credentials, public.z_documents,
  public.z_files, public.z_changes, public.z_transfers from public;

-- The Edge transport calls this RPC with its service key. The supplied hash is
-- computed by the transport from Authorization, never from client JSON.
create or replace function public.zamysel_authorize_transfer(p_hash text, p_ticket uuid, p_method text)
returns table(object_key text, size integer, mime text, direction text)
language sql security definer set search_path = public, pg_temp as $$
  select t.object_key, t.size, t.mime, t.direction
  from z_transfers t join z_credentials c on c.id = t.credential_id
  where t.id = p_ticket and c.token_hash = p_hash and not c.revoked
    and c.project_id = t.project_id and t.expires_at > now()
    and (
      (p_method = 'PUT' and t.direction = 'upload' and c.role = 'admin' and not t.committed)
      or (p_method = 'GET' and t.direction = 'download' and exists (
        select 1 from z_files f where f.project_id = t.project_id
          and f.path = t.path and not f.deleted and f.object_key = t.object_key
          and f.version = t.expected_version
      ))
    );
$$;
revoke all on function public.zamysel_authorize_transfer(text,uuid,text) from public;
-- PGlite has no Supabase roles. Production grants only the server service role.
do $$ begin
  if exists(select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on z_projects,z_credentials,z_documents,z_files,z_changes,z_transfers from anon,authenticated';
    execute 'revoke all on function public.zamysel_authorize_transfer(text,uuid,text) from anon,authenticated';
    execute 'grant all on z_projects,z_credentials,z_documents,z_files,z_changes,z_transfers to service_role';
    execute 'grant execute on function public.zamysel_authorize_transfer(text,uuid,text) to service_role';
  end if;
end $$;
